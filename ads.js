/* ---------- Ads: paid media reporting (2026-12-14) ----------
   Its own page next to the Sales L10 and RevOps L10 (sso.js tab "Ads"; anyone with Sales L10 access can open it).
   Replaces the Slack ad reports (#jf-paid-media daily form-submissions post, Meta/Google daily spend posts).
   Data: Supabase edge fn inbound-leads GET /ads -> ads_payload():
     spend = ad_spend_daily (Meta act_399884187236878 + Google Ads 4099242036, CAD, per campaign per day; n8n BvzY8uIGk9gnXosu daily 6:20 ET)
     leads = inbound_leads (same rows as the Sales L10 Leads tab) whose first touch is META PPC / Google PPC / Generic PPC,
             with discovery held / design / prop review / won dates from the show-up engine (lb_auto_showup + lb_auto_events + ae_v2_items).
   Spend is CAD. Deals are USD (deal amount); cost per close converts CAD spend to USD at inbound_leads_config.ads_cad_per_usd. */
(() => {
  const API = "https://ottvswkgqohurzilfafu.supabase.co/functions/v1/inbound-leads";
  const FROM = "2026-01-01";
  const MSP_FROM = "2026-01-01";   // MSP check runs live from Aug 26; Jan–Aug 25 paid leads were back-filled 12-14
  const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const CH = {meta:{label:"Meta", c:"#3b6fd8"}, google:{label:"Google", c:"#e0873a"}, other:{label:"Other paid (platform unknown)", c:"#8a8f98"}};
  // campaigns treated as retargeting (not acquisition): name says retargeting / remarketing / RTG, or has a "| BOFU |" part.
  // Mixed "Retargeting & MSP Database" campaigns and creatives merely named "BOFU" stay in (they also prospect the MSP list).
  const RTG_RE = /retarget|remarket|\brtg\b|\|\s*bofu\s*\|/i, RTG = {test: n => RTG_RE.test(n) && !/msp database/i.test(n)};
  const S = {data:null, err:"", kind:"m", off:0, from:"", to:"", part:"with", rtg:"all", cmp:true};
  try{ Object.assign(S, JSON.parse(localStorage.getItem("jf-ads")||"{}"), {data:null, err:""}); }catch(e){}
  const save = () => { try{ localStorage.setItem("jf-ads", JSON.stringify({kind:S.kind, from:S.from, to:S.to, part:S.part, rtg:S.rtg, cmp:S.cmp})); }catch(e){} };

  const esc = s => String(s==null?"":s).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const fmt = n => Math.round(n).toLocaleString("en-US");
  const cad = n => n==null ? "–" : "C$"+Math.round(n).toLocaleString("en-US");
  const usd = n => n==null ? "–" : "$"+Math.round(n).toLocaleString("en-US");
  const pct = (a, b) => b ? (Math.round(a/b*1000)/10)+"%" : "–";
  const $ = id => document.getElementById(id);
  const ymd = d => new Intl.DateTimeFormat("en-CA", {timeZone:"America/Toronto", year:"numeric", month:"2-digit", day:"2-digit"}).format(d);
  const addD = (s, n) => { const d = new Date(s+"T12:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0, 10); };
  const days = (a, b) => Math.round((Date.parse(b+"T12:00:00Z") - Date.parse(a+"T12:00:00Z"))/864e5) + 1;
  const nice = s => { const d = new Date(s+"T12:00:00Z"); return MON[d.getUTCMonth()]+" "+d.getUTCDate(); };
  const today = ymd(new Date());

  /* ---------- time bar ---------- */
  function period(kind, off){
    const t = new Date(today+"T12:00:00Z");
    let s, e, label;
    if(kind==="w"){ const dow = (t.getUTCDay()+6)%7; s = addD(today, -dow + 7*off); e = addD(s, 6); label = "Week of "+nice(s); }
    else if(kind==="m"){ const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth()+off, 1, 12)); s = d.toISOString().slice(0, 10);
      e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0, 12)).toISOString().slice(0, 10); label = MON[d.getUTCMonth()]+" "+d.getUTCFullYear(); }
    else if(kind==="q"){ const q0 = Math.floor(t.getUTCMonth()/3) + off, y = t.getUTCFullYear() + Math.floor(q0/4), q = ((q0%4)+4)%4;
      s = new Date(Date.UTC(y, q*3, 1, 12)).toISOString().slice(0, 10); e = new Date(Date.UTC(y, q*3+3, 0, 12)).toISOString().slice(0, 10); label = "Q"+(q+1)+" "+y; }
    else if(kind==="ytd"){ s = FROM; e = today; label = "Since Jan 1"; }
    else { s = S.from || addD(today, -29); e = S.to || today; if(e < s) [s, e] = [e, s]; label = nice(s)+" – "+nice(e); }
    const end = e > today ? today : e;   // in progress: stop at today
    return {s, e:end, full:e, label:label + (e > today && s <= today ? " (so far)" : "")};
  }
  // the period before: same length; an in-progress period compares with the same number of days of the one before
  function prev(p){
    if(S.kind==="ytd") return null;
    if(S.kind==="custom"){ const n = days(p.s, p.e); return {s:addD(p.s, -n), e:addD(p.s, -1)}; }
    const q = period(S.kind, S.off-1), n = days(p.s, p.e);
    return {s:q.s, e:addD(q.s, n-1) > q.full ? q.full : addD(q.s, n-1), label:q.label};
  }

  /* ---------- data ---------- */
  async function load(){
    try{
      let j;
      if(window.JF_DEMO) j = await (await fetch("demo-ads.json", {cache:"no-store"})).json();
      else{
        const res = await fetch(API+"/ads?since="+FROM, {headers:{Authorization:"Bearer "+(localStorage.getItem("jf_token")||"")}, cache:"no-store"});
        j = await res.json().catch(()=>({}));
        if(!res.ok || j.ok===false) throw new Error(j.error || ("HTTP "+res.status));
      }
      const obj = (cols, rows) => (rows||[]).map(a => Object.fromEntries(cols.map((k, i) => [k, a[i]])));
      const leads = obj(j.lead_cols, j.leads).map(r => ({...r,
        ch: /META PPC/i.test(r.channel_first) ? "meta" : /Google PPC/i.test(r.channel_first) ? "google" : "other",
        partial: !!r.meta_only || /partial \(stopped early\)/.test(r.form_detail||"")}));
      const spend = obj(j.spend_cols, j.spend).map(r => ({...r, spend_cad:+r.spend_cad, rtg:RTG.test(r.campaign||"")}));
      const runs = Object.fromEntries((j.runs||[]).map(r => [r.channel, r]));
      S.data = {leads, spend, runs, fx:+j.cad_per_usd || 1.4}; S.err = "";
    }catch(e){ S.err = "Could not load the ads data: "+e.message; }
    render();
  }

  // spend for a channel over [s, e]; null when that channel's spend was never loaded or doesn't reach the end of the range
  function loadedThrough(ch){ const r = S.data.runs[ch]; return r && r.last_ok ? ymd(new Date(r.last_ok)) : null; }
  function spendOf(ch, s, e, camp, allCamps){
    const lt = loadedThrough(ch); if(!lt || s > lt) return null;
    return S.data.spend.filter(r => r.channel===ch && r.date >= s && r.date <= e && (camp==null || r.campaign===camp) && (allCamps || S.rtg==="all" || !r.rtg))
      .reduce((a, r) => a + r.spend_cad, 0);
  }
  const keep = r => S.part==="with" ? true : S.part==="without" ? !r.partial : r.partial;
  const leadsIn = (s, e) => S.data.leads.filter(r => r.lead_date >= s && r.lead_date <= e && keep(r));

  const isMsp = r => r.msp_check==="Confirmed MSP";
  const CSTI = /^(Interested Prospect|Interested)$/;
  function stats(L, spend, full){
    const x = {L, spend, msp:L.filter(isMsp), booked:L.filter(r => r.deal_id), disco:L.filter(r => r.disco_at), design:L.filter(r => r.design_at),
      prop:L.filter(r => r.prop_at), cst:L.filter(r => CSTI.test(r.deal_stage||"")), won:L.filter(r => r.deal_won)};
    x.mrr = x.won.reduce((a, r) => a + (+r.deal_amount||0), 0);
    const per = (k) => !spend || !x[k].length ? null : spend / x[k].length;   // no spend (e.g. platform unknown) = no cost, not C$0
    x.cpl = per("L"); x.cpm = per("msp"); x.cpb = per("booked"); x.cpd = per("disco");
    // cost per close always uses ALL spend (retargeting included): closes from retargeting ads stay in the count, so leaving their spend out would flatter it
    const fs = full === undefined ? spend : full;
    x.full = fs; x.cpcCad = !fs || !x.won.length ? null : fs / x.won.length; x.cpc = x.cpcCad == null ? null : x.cpcCad / S.data.fx;   // CAD, and USD to compare with MRR
    return x;
  }

  /* ---------- numbers open the leads behind them ---------- */
  const LISTS = new Map(); let lid = 0;
  const num = (rows, title, txt) => { if(!rows.length) return txt ?? "0"; const id = "a"+(++lid); LISTS.set(id, {rows, title}); return `<button class="ad-n" type="button" data-ad="${id}">${txt ?? fmt(rows.length)}</button>`; };

  /* ---------- page ---------- */
  document.body.insertAdjacentHTML("beforeend", `
  <div class="wrap ad-wrap">
    <header class="top"><div><h1>Ads</h1><div class="ad-sync" id="adSync"></div></div></header>
    <p class="ad-lede">What paid media costs and what it brings in: Meta and Google spend next to the leads those ads produced, how many were MSPs, and how far they got in the sales process.</p>
    <div id="adWarn"></div>
    <div class="ad-bar">
      <div class="seg" id="adKind" role="group" aria-label="Period">
        <button data-k="w">Week</button><button data-k="m">Month</button><button data-k="q">Quarter</button><button data-k="ytd">Since Jan 1</button><button data-k="custom">Custom</button></div>
      <div class="ad-nav"><button class="btn ghost" id="adPrev" aria-label="Previous period">◀</button><b id="adLabel"></b><button class="btn ghost" id="adNext" aria-label="Next period">▶</button></div>
      <span class="ad-custom" id="adCustom"><input type="date" id="adFrom" min="${FROM}" aria-label="From"> to <input type="date" id="adTo" min="${FROM}" aria-label="To"></span>
      <label class="ad-chk"><input type="checkbox" id="adCmp"> vs the period before</label>
    </div>
    <div class="ad-bar">
      <div class="ad-f"><span>Partials (didn't finish the form)</span><div class="seg" id="adPart" role="group" aria-label="Partial leads">
        <button data-p="with">With partials</button><button data-p="without">Without partials</button><button data-p="only">Only partials</button></div></div>
      <div class="ad-f"><span>Spend</span><div class="seg" id="adRtg" role="group" aria-label="Which spend">
        <button data-r="all">All campaigns</button><button data-r="acq">Without retargeting</button></div></div>
    </div>
    <div class="ad-tiles" id="adTiles"></div>
    <h2 class="ad-h">By channel</h2><div id="adCh"></div>
    <h2 class="ad-h">MSP check, by channel</h2><div id="adMsp"></div>
    <h2 class="ad-h">Meta leads, by how they came in</h2><p class="ad-note">Meta instant form = filled the form inside Facebook/Instagram. Form on our website = clicked a Meta ad and filled our form on the landing page (which form version was live is listed under it). Spend can't be split this way: the same campaigns send people to both.</p><div id="adEntry"></div>
    <h2 class="ad-h">By campaign</h2><p class="ad-note" id="adCampNote"></p><div id="adCamp"></div>
    <h2 class="ad-h">Since Jan 1, by month</h2>
    <div class="ad-chart" id="adChart"></div><div class="ad-key" id="adKey"></div><div id="adMonths"></div>
    <details class="how"><summary>How this is counted</summary><div>
      <p><b>Spend</b> comes straight from the Meta and Google Ads accounts (both bill in Canadian dollars), per campaign per day, loaded every morning at 6:20 ET. The last 7 days are re-loaded each time because the platforms correct recent days. <i>Without retargeting</i> leaves out campaigns whose name says retargeting, BOFU, RTG or remarketing: that money goes to people who already know us, not new prospects. Campaigns that mix retargeting with the MSP database stay in. Leads from retargeting campaigns still count as leads either way.</p>
      <p><b>Leads</b> are the same leads as the Sales L10 Leads tab, kept to the paid ones: first touch <i>Inbound - META PPC</i> (Meta) or <i>Inbound - Google PPC</i> (Google). <i>Inbound - Generic PPC</i> has no platform, so it has its own row and no spend. A lead counts in the period its form came in.</p>
      <p><b>Everything after the lead</b> (booked, discovery held, design, prop review, CST interested, won) is counted for those same leads, whenever it happened. So a recent period looks worse until its leads have had time to move.</p>
      <p><b>Confirmed MSP</b> = the MSP check says Confirmed MSP. The hit rate is out of <i>all</i> leads; leads the check didn't reach show in the MSP check table, never dropped. The check runs on every new lead since Aug 26, 2026; earlier paid leads were checked afterwards with the same checker (Dec 14).</p>
      <p><b>Booked</b> = a deal was created for the lead. <b>Discovery held</b> = the show-up engine says they showed (first time, moved or came back), with approved corrections. <b>Design / audit</b> = design booked (old process) or audit booked (3-call close). <b>Prop review</b> = proposal review held. <b>CST interested</b> = the deal sits in the CST Interested Prospect stage now. <b>Won</b> = the deal is Closed Won; MRR is its amount in US dollars.</p>
      <p><b>Cost per lead / MSP lead / booked call / discovery</b> = spend ÷ that count, in Canadian dollars. <b>Cost per close</b> = all ad spend in the period ÷ closes, in Canadian dollars like the spend; the US-dollar figure under it is the same number converted at the rate shown, to compare with MRR. It always counts all campaigns, retargeting included, even with <i>Without retargeting</i> on: closes that came from retargeting ads are in the count, so their spend has to be too. Closes come weeks after the spend: read cost per close over a quarter or more, not a week.</p>
      <p><b>Meta campaign</b> is only known for Meta lead form leads (the form carries it). VSL and website leads from Meta ads show as "campaign not on the lead".</p>
      <p><b>How the lead came in</b> (Meta only): <i>Meta lead form</i> = the lead filled Meta's instant form (it reached us through the Meta lead-form feed, even if they booked a call afterwards). <i>Form on our website</i> = any form on our own pages. The form itself changed during the year (a GHL form in January, the GHL VSL survey from Jan 30, ROASForm from the summer), which is why the versions are listed under the row; the lead record doesn't say which page the form was on. <i>No form on record</i> = Meta first touch but no form captured (e.g. booked straight from a calendar link).</p>
    </div></details>
  </div>
  <dialog id="adDlg" class="ad-dlg"><form method="dialog"><div class="ad-dlg-h"><div><b id="adDlgT"></b><div class="ad-note" id="adDlgS"></div></div><button class="btn ghost" aria-label="Close">✕</button></div></form><div id="adDlgL"></div></dialog>`);
  document.head.insertAdjacentHTML("beforeend", `<style>
    .ad-wrap{max-width:1180px}
    .ad-sync{color:var(--muted);font-size:13px;margin-top:8px}
    .ad-lede{margin:-8px 0 16px;max-width:78ch}
    .ad-warn{border:1px solid color-mix(in srgb,var(--behind) 45%,transparent);background:color-mix(in srgb,var(--behind) 9%,var(--panel));border-radius:10px;padding:10px 14px;margin:0 0 14px;font-size:14px}
    .ad-bar{display:flex;flex-wrap:wrap;gap:10px 18px;align-items:flex-end;margin:0 0 12px}
    .ad-nav{display:flex;align-items:center;gap:8px}.ad-nav .btn{padding:6px 10px}
    .ad-custom input{border:1px solid var(--line);background:var(--panel);border-radius:8px;padding:5px 8px}
    .ad-f{display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--muted)}
    .ad-chk{font-size:14px;color:var(--muted);display:flex;gap:6px;align-items:center}
    .seg{display:inline-flex;border:1px solid var(--line);border-radius:9px;overflow:hidden;background:var(--panel)}
    .seg button{border:0;background:transparent;padding:7px 12px;cursor:pointer;font-weight:600;color:var(--muted);font-size:14px}
    .seg button[aria-pressed="true"]{background:var(--ink);color:var(--paper)}
    .ad-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:6px 0 8px}
    .ad-tile{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
    .ad-tile .k{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
    .ad-tile .v{font-family:var(--display);font-size:32px;font-weight:700;line-height:1.1;margin-top:2px}
    .ad-tile .s{font-size:13px;color:var(--muted)}
    .ad-d{font-size:12.5px;margin-top:2px}.ad-d.up{color:var(--ahead)}.ad-d.dn{color:var(--behind)}.ad-d.eq{color:var(--muted)}
    .ad-h{font-family:var(--display);font-size:24px;margin:26px 0 8px}
    .ad-note{font-size:13px;color:var(--muted);margin:0 0 8px}
    .ad-tw{overflow-x:auto;background:var(--panel);border:1px solid var(--line);border-radius:12px}
    .ad-t{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}
    .ad-t th,.ad-t td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
    .ad-t th:first-child,.ad-t td:first-child{text-align:left;white-space:normal;min-width:160px}
    .ad-t th{font-size:12px;color:var(--muted);font-weight:600;background:color-mix(in srgb,var(--track) 55%,var(--panel));position:sticky;top:0}
    .ad-t tr.tot td{font-weight:700;border-top:2px solid var(--line)}
    .ad-t td small{display:block;color:var(--muted);font-size:11.5px}
    .ad-t tr.grp td{background:color-mix(in srgb,var(--track) 40%,var(--panel));font-weight:600}
    .ad-sw{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}
    button.ad-n{all:unset;cursor:pointer;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}
    button.ad-n:hover{text-decoration-color:currentColor}button.ad-n:focus-visible{outline:2px solid var(--fill);outline-offset:2px}
    .ad-chart svg{display:block;width:100%;height:auto}.ad-chart text{font-size:11px;fill:var(--muted)}.ad-chart text.val{fill:var(--ink);font-weight:600}
    .ad-chart line.grid{stroke:var(--line)}
    .ad-key{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:var(--muted);margin:6px 0 10px}
    .ad-key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
    .how{margin-top:26px;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 16px}
    .how summary{cursor:pointer;font-weight:600}.how p{font-size:14px;max-width:90ch}
    .ad-dlg{width:min(1240px,calc(100vw - 24px));border:1px solid var(--line);border-radius:14px;background:var(--paper);color:var(--ink);padding:16px}
    .ad-lt td.ad-camp{white-space:normal;max-width:260px;min-width:180px;word-break:break-word;font-size:13px}.ad-lt td{vertical-align:top}.ad-lt td small a{color:inherit}.ad-lt td{text-align:left}.ad-lt th{text-align:left}
    a.ad-a{color:inherit;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}a.ad-a:hover{text-decoration-color:currentColor}
    .ad-dlg::backdrop{background:rgba(10,20,40,.45)}
    .ad-dlg-h{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:10px}
    .ad-dlg-h b{font-size:18px}
    .ad-tag{display:inline-block;font-size:12px;padding:1px 7px;border-radius:999px;background:var(--chip);color:var(--muted);margin:2px 4px 0 0}
    .ad-tag.won{background:color-mix(in srgb,#2e9e5b 18%,transparent);color:#1f7a44}
    @media (max-width:640px){.ad-tile .v{font-size:26px}}
  </style>`);

  /* ---------- controls ---------- */
  $("adKind").querySelectorAll("button").forEach(b => b.onclick = () => { S.kind = b.dataset.k; S.off = 0; save(); render(); });
  $("adPrev").onclick = () => { S.off--; render(); };
  $("adNext").onclick = () => { if(S.off < 0) S.off++; render(); };
  $("adFrom").onchange = e => { S.from = e.target.value; save(); render(); };
  $("adTo").onchange = e => { S.to = e.target.value; save(); render(); };
  $("adCmp").onchange = e => { S.cmp = e.target.checked; save(); render(); };
  $("adPart").querySelectorAll("button").forEach(b => b.onclick = () => { S.part = b.dataset.p; save(); render(); });
  $("adRtg").querySelectorAll("button").forEach(b => b.onclick = () => { S.rtg = b.dataset.r; save(); render(); });
  document.addEventListener("click", e => { const b = e.target.closest("[data-ad]"); if(!b) return; const x = LISTS.get(b.dataset.ad); if(x) openList(x.title, x.rows); });
  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if(S.data) renderMonths(); }, 150); });

  function delta(a, b, opt){
    if(!S.cmp || b==null || a==null) return "";
    if(!b && !a) return `<div class="ad-d eq">same as before</div>`;
    const d = a - b, lowerBetter = opt && opt.lower;
    const cls = !d ? "eq" : (d > 0) !== !!lowerBetter ? "up" : "dn";
    const shown = opt && opt.money ? (opt.money==="usd" ? usd(Math.abs(d)) : cad(Math.abs(d))) : fmt(Math.abs(d));
    return `<div class="ad-d ${cls}">${d > 0 ? "▲" : d < 0 ? "▼" : "="} ${shown} vs ${opt && opt.money ? (opt.money==="usd" ? usd(b) : cad(b)) : fmt(b)} before</div>`;
  }

  function render(){
    LISTS.clear(); lid = 0;
    $("adKind").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.k===S.kind)));
    $("adPart").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.p===S.part)));
    $("adRtg").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.r===S.rtg)));
    $("adCmp").checked = !!S.cmp;
    const p = period(S.kind, S.off);
    $("adLabel").textContent = p.label;
    $("adCustom").hidden = S.kind!=="custom";
    $("adPrev").hidden = $("adNext").hidden = S.kind==="custom" || S.kind==="ytd";
    $("adNext").disabled = S.off >= 0;
    if(S.kind==="custom"){ $("adFrom").value = p.s; $("adTo").value = p.e; $("adFrom").max = $("adTo").max = today; }
    if(S.err){ $("adTiles").innerHTML = `<p class="ad-warn">${esc(S.err)}</p>`; return; }
    if(!S.data){ $("adTiles").innerHTML = `<p class="ad-note">Loading…</p>`; return; }
    syncLine();
    const pv = prev(p);
    // ---- per channel ----
    const chs = ["meta", "google", "other"];
    const cur = {}, bef = {};
    chs.forEach(ch => {
      const sp = ch==="other" ? 0 : spendOf(ch, p.s, p.e);
      cur[ch] = stats(leadsIn(p.s, p.e).filter(r => r.ch===ch), sp, ch==="other" ? 0 : spendOf(ch, p.s, p.e, null, true));
      if(pv) bef[ch] = stats(leadsIn(pv.s, pv.e).filter(r => r.ch===ch), ch==="other" ? 0 : spendOf(ch, pv.s, pv.e), ch==="other" ? 0 : spendOf(ch, pv.s, pv.e, null, true));
    });
    const tot = (o) => { const L = chs.flatMap(ch => o[ch].L), sp = chs.some(ch => o[ch].spend==null) ? null : chs.reduce((a, ch) => a + o[ch].spend, 0), fu = chs.some(ch => o[ch].full==null) ? null : chs.reduce((a, ch) => a + o[ch].full, 0); return stats(L, sp, fu); };
    const T = tot(cur), TB = pv ? tot(bef) : null;
    // ---- tiles: all paid ----
    const tile = (k, v, s, d) => `<div class="ad-tile"><div class="k">${k}</div><div class="v">${v}</div>${d||""}<div class="s">${s}</div></div>`;
    const preMsp = p.e < MSP_FROM;
    $("adTiles").innerHTML =
      tile("Ad spend", T.spend==null ? "–" : cad(T.spend), T.spend==null ? "Incomplete: "+["meta", "google"].map(ch => CH[ch].label+" "+(cur[ch].spend==null ? "not loaded" : cad(cur[ch].spend))).join(" · ") : "Meta "+cad(cur.meta.spend)+" · Google "+cad(cur.google.spend), TB && T.spend!=null && TB.spend!=null ? delta(T.spend, TB.spend, {money:"cad", lower:true}) : "") +
      tile("Paid leads", num(T.L, "Paid leads"), "Meta "+cur.meta.L.length+" · Google "+cur.google.L.length+(cur.other.L.length ? " · other "+cur.other.L.length : ""), TB ? delta(T.L.length, TB.L.length) : "") +
      tile("Confirmed MSP", preMsp ? "–" : num(T.msp, "Confirmed MSP paid leads"), preMsp ? "MSP check starts in August" : pct(T.msp.length, T.L.length)+" of paid leads", TB && !preMsp ? delta(T.msp.length, TB.msp.length) : "") +
      tile("Cost per lead", cad(T.cpl), "Cost per MSP lead "+cad(T.cpm), TB ? delta(T.cpl, TB.cpl, {money:"cad", lower:true}) : "") +
      tile("Booked a call", num(T.booked, "Paid leads who booked a call"), pct(T.booked.length, T.L.length)+" of leads · "+cad(T.cpb)+" each", TB ? delta(T.booked.length, TB.booked.length) : "") +
      tile("Discovery held", num(T.disco, "Paid leads whose discovery call happened"), pct(T.disco.length, T.booked.length)+" of booked · "+cad(T.cpd)+" each", TB ? delta(T.disco.length, TB.disco.length) : "") +
      tile("Won", num(T.won, "Paid leads who closed"), (T.cpcCad==null ? "no cost per close yet" : cad(T.cpcCad)+" per close (US$"+fmt(Math.round(T.cpc))+")")+" · "+usd(T.mrr)+" MRR"+(S.rtg!=="all" ? " · cost per close includes retargeting spend" : ""), TB ? delta(T.won.length, TB.won.length) : "");
    // ---- channel table ----
    const COLS = [
      ["Spend (CAD)", s => s.spend==null ? "not loaded" : cad(s.spend)],
      ["Leads", s => num(s.L, "Leads")],
      ["Confirmed MSP", s => num(s.msp, "Confirmed MSP")],
      ["MSP hit rate", s => pct(s.msp.length, s.L.length)],
      ["Cost / lead", s => cad(s.cpl)],
      ["Cost / MSP lead", s => cad(s.cpm)],
      ["Booked", s => num(s.booked, "Booked a call")],
      ["Cost / booked", s => cad(s.cpb)],
      ["Discovery held", s => num(s.disco, "Discovery held")],
      ["Cost / discovery", s => cad(s.cpd)],
      ["Design / audit", s => num(s.design, "Design or audit booked")],
      ["Prop review", s => num(s.prop, "Proposal review held")],
      ["CST interested", s => num(s.cst, "CST Interested Prospect")],
      ["Won", s => num(s.won, "Won")],
      ["MRR (USD)", s => s.mrr ? usd(s.mrr) : "–"],
      ["Cost / close", s => s.cpcCad==null ? "–" : cad(s.cpcCad)+`<small>US$${fmt(Math.round(s.cpc))}</small>`],
    ];
    const rowOf = (name, s, b, sw) => `<tr><td>${sw ? `<i class="ad-sw" style="background:${sw}"></i>` : ""}${esc(name)}${b && S.cmp ? `<small>before: ${fmt(b.L.length)} leads${b.spend!=null ? " · "+cad(b.spend) : ""}</small>` : ""}</td>${COLS.map(c => `<td>${c[1](s)}</td>`).join("")}</tr>`;
    $("adCh").innerHTML = `<div class="ad-tw"><table class="ad-t"><thead><tr><th>Channel</th>${COLS.map(c => `<th>${c[0]}</th>`).join("")}</tr></thead><tbody>${
      chs.filter(ch => ch!=="other" || cur.other.L.length || (bef.other && bef.other.L.length)).map(ch => rowOf(CH[ch].label, cur[ch], pv && bef[ch], CH[ch].c)).join("")
      }<tr class="tot"><td>All paid</td>${COLS.map(c => `<td>${c[1](T)}</td>`).join("")}</tr></tbody></table></div>`;
    // ---- MSP check table ----
    const MK = [["Confirmed MSP", r => r.msp_check==="Confirmed MSP"], ["Not MSP", r => r.msp_check==="Not MSP"],
      ["Couldn't tell (scrubber)", r => r.msp_check==="Unclassified by scrubber"], ["Personal email, not checked", r => r.msp_check==="Personal email - unverified"],
      ["Not checked", r => !r.msp_check || !["Confirmed MSP","Not MSP","Unclassified by scrubber","Personal email - unverified"].includes(r.msp_check)]];
    $("adMsp").innerHTML = `<div class="ad-tw"><table class="ad-t"><thead><tr><th>Channel</th><th>Leads</th>${MK.map(m => `<th>${m[0]}</th>`).join("")}</tr></thead><tbody>${
      [...chs.filter(ch => cur[ch].L.length).map(ch => [CH[ch].label, cur[ch].L]), ["All paid", T.L]].map(([n, L], i, a) =>
        `<tr class="${i===a.length-1 ? "tot" : ""}"><td>${esc(n)}</td><td>${num(L, n+": leads")}</td>${MK.map(m => { const x = L.filter(m[1]); return `<td>${num(x, n+": "+m[0])}<small>${pct(x.length, L.length)}</small></td>`; }).join("")}</tr>`).join("")
      }</tbody></table></div>` + `<p class="ad-note">Leads from before Aug 26 were MSP-checked afterwards (12-14 back-fill); a few with no CRM record stay "Not checked".</p>`;
    renderEntry(p, pv);
    renderCampaigns(p);
    renderMonths();
  }

  // Meta leads split by entry point: Meta instant form vs a form on our website vs no form on record.
  // The website form changed over the year (GHL "Growth Session" form in Jan -> GHL "VSL Survey" Jan 30-Oct -> ROASForm), but it is the same step,
  // and the form name says nothing about which page it sat on, so it is one row; the versions are listed under it.
  const WEB = "Form on our website", NOFORM = "No form on record (calendar / other)";
  const entryOf = r => r.in_meta ? "Meta instant form" : (r.form && !/^(Facebook|Calendly)$/i.test(r.form.trim())) ? WEB : NOFORM;
  const formVer = r => /^ROASForm$/i.test(r.form||"") ? "ROASForm" : /VSL Survey/i.test(r.form||"") ? "GHL VSL survey" : /GROWTH SESSION/i.test(r.form||"") ? "GHL form (Jan)" : (r.form||"").trim();
  function renderEntry(p, pv){
    const names = ["Meta instant form", WEB, NOFORM];
    const L = leadsIn(p.s, p.e).filter(r => r.ch==="meta"), B = pv ? leadsIn(pv.s, pv.e).filter(r => r.ch==="meta") : null;
    if(!L.length && !(B && B.length)){ $("adEntry").innerHTML = `<p class="ad-note">No Meta leads in this period.</p>`; return; }
    const cols = [["Leads", s => num(s.L, "Leads")], ["Share", (s, all) => pct(s.L.length, all)], ["Confirmed MSP", s => num(s.msp, "Confirmed MSP")], ["MSP hit rate", s => pct(s.msp.length, s.L.length)],
      ["Booked", s => num(s.booked, "Booked a call")], ["Book rate", s => pct(s.booked.length, s.L.length)], ["Discovery held", s => num(s.disco, "Discovery held")],
      ["Won", s => num(s.won, "Won")], ["Close rate", s => pct(s.won.length, s.L.length)], ["MRR (USD)", s => s.mrr ? usd(s.mrr) : "–"]];
    const rows = names.map(n => ({n, s:stats(L.filter(r => entryOf(r)===n), null), b:B ? B.filter(r => entryOf(r)===n).length : null})).filter(x => x.s.L.length || x.b);
    const all = stats(L, null);
    $("adEntry").innerHTML = `<div class="ad-tw"><table class="ad-t"><thead><tr><th>How the lead came in</th>${cols.map(c => `<th>${c[0]}</th>`).join("")}</tr></thead><tbody>${
      rows.map(x => `<tr><td>${esc(x.n)}${x.n===WEB && x.s.L.length ? `<small>${esc(Object.entries(x.s.L.reduce((a, r) => (a[formVer(r)] = (a[formVer(r)]||0) + 1, a), {})).sort((a, b) => b[1]-a[1]).map(([k, v]) => k+" "+v).join(" · "))}</small>` : ""}${S.cmp && x.b!=null ? `<small>before: ${fmt(x.b)} leads</small>` : ""}</td>${cols.map(c => `<td>${c[1](x.s, L.length)}</td>`).join("")}</tr>`).join("")
      }<tr class="tot"><td>All Meta</td>${cols.map(c => `<td>${c[1](all, L.length)}</td>`).join("")}</tr></tbody></table></div>`;
  }

  function syncLine(){
    const R = S.data.runs, bits = ["meta", "google"].map(ch => { const r = R[ch], lt = loadedThrough(ch);
      return `${CH[ch].label} spend: ${lt ? "loaded "+nice(lt) : "not loaded"}`; });
    bits.push("Deals in USD · spend in CAD · C$"+S.data.fx.toFixed(2)+" = US$1");
    $("adSync").textContent = bits.join(" · ");
    const warn = ["meta", "google"].filter(ch => !loadedThrough(ch) || (R[ch] && !R[ch].ok)).map(ch => {
      const r = R[ch] || {}, tok = /access token|Session has expired|OAuthException/i.test(r.error||"");
      return `<b>${CH[ch].label} spend ${loadedThrough(ch) ? "stopped loading after "+nice(loadedThrough(ch)) : "isn't loaded yet"}.</b> ` +
        (tok ? "The Meta access token in n8n has expired, so the daily spend pull can't read the ad account. Spend, cost per lead and cost per close for Meta show – until it's renewed; leads and everything after them are complete."
             : "The last load failed. Spend-based numbers for this channel show –.");
    });
    $("adWarn").innerHTML = warn.length ? `<div class="ad-warn">${warn.join("<br>")}</div>` : "";
  }

  // campaigns: spend from the ad accounts next to the leads that carry the campaign name (Meta lead forms only)
  function renderCampaigns(p){
    const L = leadsIn(p.s, p.e), rows = [];
    ["meta", "google"].forEach(ch => {
      const lt = loadedThrough(ch);
      const sp = new Map(); S.data.spend.filter(r => r.channel===ch && r.date >= p.s && r.date <= p.e && (S.rtg==="all" || !r.rtg)).forEach(r => sp.set(r.campaign, (sp.get(r.campaign)||0) + r.spend_cad));
      const cl = L.filter(r => r.ch===ch);
      const byC = new Map(); if(ch==="meta") cl.forEach(r => { const k = r.campaign || ""; (byC.get(k) || byC.set(k, []).get(k)).push(r); });
      const names = new Set([...sp.keys(), ...[...byC.keys()].filter(Boolean)]);
      const list = [...names].map(n => ({ch, n, spend: lt ? (sp.get(n)||0) : null, rtg:RTG.test(n||""), s:stats(byC.get(n)||[], lt ? (sp.get(n)||0) : null)}));
      list.sort((a, b) => (b.spend||0) - (a.spend||0) || b.s.L.length - a.s.L.length);
      const rest = ch==="meta" ? (byC.get("")||[]) : cl;
      if(list.length || rest.length) rows.push({grp:CH[ch].label, ch, list, rest});
    });
    $("adCampNote").textContent = "Spend per campaign comes from the ad account. Leads only line up with a campaign when the form carries its name (Meta lead forms); everything else sits on the \"campaign not on the lead\" row.";
    if(!rows.length){ $("adCamp").innerHTML = `<p class="ad-note">No campaign spend or paid leads in this period.</p>`; return; }
    const tr = (n, s, tag) => `<tr><td>${esc(n)}${tag||""}</td><td>${s.spend==null ? "–" : cad(s.spend)}</td><td>${num(s.L, n)}</td><td>${num(s.msp, n+": MSP")}</td><td>${cad(s.cpl)}</td><td>${num(s.booked, n+": booked")}</td><td>${num(s.disco, n+": discovery held")}</td><td>${num(s.won, n+": won")}</td></tr>`;
    $("adCamp").innerHTML = `<div class="ad-tw"><table class="ad-t"><thead><tr><th>Campaign</th><th>Spend (CAD)</th><th>Leads</th><th>MSP</th><th>Cost / lead</th><th>Booked</th><th>Discovery held</th><th>Won</th></tr></thead><tbody>${
      rows.map(g => `<tr class="grp"><td colspan="8"><i class="ad-sw" style="background:${CH[g.ch].c}"></i>${esc(g.grp)}${loadedThrough(g.ch) ? "" : " · spend not loaded"}</td></tr>` +
        g.list.map(x => tr(x.n || "(no name)", x.s, x.rtg ? ` <span class="ad-tag">retargeting</span>` : "")).join("") +
        (g.rest.length ? tr("Campaign not on the lead"+(g.ch==="meta" ? " (VSL, website)" : ""), stats(g.rest, null)) : "")).join("")
      }</tbody></table></div>`;
  }

  // since Jan 1: spend per month stacked by channel, with paid leads per month on top
  function renderMonths(){
    const months = []; for(let d = new Date(FROM+"T12:00:00Z"); d.toISOString().slice(0, 10) <= today; d.setUTCMonth(d.getUTCMonth()+1)) months.push(d.toISOString().slice(0, 7));
    const mEnd = m => { const d = new Date(m+"-01T12:00:00Z"); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0, 12)).toISOString().slice(0, 10); };
    const M = months.map(m => { const s = m+"-01", e = mEnd(m) > today ? today : mEnd(m);
      const sp = {meta:spendOf("meta", s, e), google:spendOf("google", s, e)};
      const L = leadsIn(s, e); const all = stats(L, sp.meta==null || sp.google==null ? null : sp.meta + sp.google);
      return {m, s, e, sp, L, all, meta:L.filter(r => r.ch==="meta").length, google:L.filter(r => r.ch==="google").length}; });
    const el = $("adChart"), W = Math.max(320, el.clientWidth || 900), H = 250, Lm = 56, Rm = 8, Tm = 20, Bm = 26, w = W-Lm-Rm, h = H-Tm-Bm;
    const max = Math.max(1, ...M.map(x => (x.sp.meta||0) + (x.sp.google||0)));
    const step = (() => { const r = max/4, p = Math.pow(10, Math.floor(Math.log10(r))); return [1, 2, 2.5, 5, 10].map(k => k*p).find(k => k >= r); })();
    const top = step*Math.ceil(max/step), yv = v => Tm + h - v/top*h, bw = w/M.length, gap = Math.min(12, bw*.28);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Ad spend per month by channel, with paid leads">`;
    for(let v = 0; v <= top; v += step) svg += `<line class="grid" x1="${Lm}" x2="${Lm+w}" y1="${yv(v)}" y2="${yv(v)}"/><text x="${Lm-6}" y="${yv(v)+4}" text-anchor="end">${v >= 1000 ? (v/1000)+"k" : v}</text>`;
    M.forEach((x, i) => { const X = Lm + i*bw + gap/2; let acc = 0;
      ["meta", "google"].forEach(ch => { const v = x.sp[ch]||0; if(!v) return;
        svg += `<rect x="${X}" y="${yv(acc+v)}" width="${bw-gap}" height="${yv(acc)-yv(acc+v)}" fill="${CH[ch].c}"><title>${MON[+x.m.slice(5)-1]} · ${CH[ch].label}: ${cad(v)}</title></rect>`; acc += v; });
      svg += `<text class="val" x="${X+(bw-gap)/2}" y="${yv(acc)-6}" text-anchor="middle">${x.L.length} leads</text>`;
      svg += `<text x="${X+(bw-gap)/2}" y="${H-8}" text-anchor="middle">${MON[+x.m.slice(5)-1]}${x.m===today.slice(0, 7) ? "*" : ""}</text>`; });
    el.innerHTML = svg+"</svg>";
    $("adKey").innerHTML = `<span><i style="background:${CH.meta.c}"></i>Meta spend (CAD)</span><span><i style="background:${CH.google.c}"></i>Google spend (CAD)</span><span>number on top = paid leads that month · * = month so far</span>` +
      (!loadedThrough("meta") ? `<span>Meta spend isn't loaded yet, so the bars show Google only</span>` : "");
    $("adMonths").innerHTML = `<div class="ad-tw"><table class="ad-t"><thead><tr><th>Month</th><th>Meta spend</th><th>Google spend</th><th>Meta leads</th><th>Google leads</th><th>Confirmed MSP</th><th>Cost / lead</th><th>Cost / MSP lead</th><th>Booked</th><th>Discovery held</th><th>Won</th><th>MRR (USD)</th></tr></thead><tbody>${
      M.map(x => { const lab = MON[+x.m.slice(5)-1]+" "+x.m.slice(0, 4);
        return `<tr><td>${lab}${x.m===today.slice(0, 7) ? " <small>so far</small>" : ""}</td><td>${x.sp.meta==null ? "–" : cad(x.sp.meta)}</td><td>${x.sp.google==null ? "–" : cad(x.sp.google)}</td>` +
          `<td>${num(x.L.filter(r => r.ch==="meta"), lab+": Meta leads")}</td><td>${num(x.L.filter(r => r.ch==="google"), lab+": Google leads")}</td>` +
          `<td>${x.e < MSP_FROM ? "–" : num(x.all.msp, lab+": Confirmed MSP")}</td><td>${cad(x.all.cpl)}</td><td>${cad(x.all.cpm)}</td>` +
          `<td>${num(x.all.booked, lab+": booked")}</td><td>${num(x.all.disco, lab+": discovery held")}</td><td>${num(x.all.won, lab+": won")}</td><td>${x.all.mrr ? usd(x.all.mrr) : "–"}</td></tr>`; }).join("")
      }</tbody></table></div>`;
  }

  /* ---------- the leads behind a number ---------- */
  function openList(title, rows){
    rows = [...rows].sort((a, b) => b.lead_date.localeCompare(a.lead_date));
    $("adDlgT").textContent = title+" ("+rows.length+")";
    $("adDlgS").textContent = period(S.kind, S.off).label+" · click a name for the HubSpot contact, the stage for the deal";
    const link = (u, t, cls) => `<a href="${u}" target="_blank" rel="noopener"${cls ? ` class="${cls}"` : ""}>${t}</a>`;
    const HSC = id => "https://app.hubspot.com/contacts/1905790/record/0-1/"+encodeURIComponent(id);
    const HSD = id => "https://app.hubspot.com/contacts/1905790/record/0-3/"+encodeURIComponent(id);
    const GHL = id => "https://app.gohighlevel.com/v2/location/7y5W6fGX5DefexubGZSC/contacts/detail/"+encodeURIComponent(id);
    $("adDlgL").innerHTML = `<div class="ad-tw"><table class="ad-t ad-lt"><thead><tr><th>Lead</th><th>Date</th><th>Where it got to</th><th>MSP check</th><th>Campaign / form</th></tr></thead><tbody>${
      rows.map(r => { const steps = [r.deal_id && "booked", r.disco_at && "discovery held", r.design_at && "design/audit", r.prop_at && "prop review"].filter(Boolean);
        const nm = esc(r.name || r.email || "(no name)");
        const name = r.hs_id ? link(HSC(r.hs_id), nm, "ad-a") : r.ghl_id ? link(GHL(r.ghl_id), nm, "ad-a") : nm;
        const stTxt = r.deal_won ? `<span class="ad-tag won">won${r.deal_amount ? " · "+usd(r.deal_amount)+" MRR" : ""}</span>` : esc(r.deal_stage || (r.deal_id ? "Deal" : "Not booked"));
        const stage = r.deal_id ? link(HSD(r.deal_id), stTxt, "ad-a") : stTxt;
        const extra = r.ghl_id ? " · "+link(GHL(r.ghl_id), "GHL") : (!r.hs_id ? " · not in HubSpot/GHL" : "");
        return `<tr><td>${name}<small>${esc(r.email || r.domain || "")}${extra}</small></td><td>${nice(r.lead_date)}<small>${esc(CH[r.ch].label)}${r.partial ? " · partial" : ""}</small></td>` +
          `<td>${stage}<small>${esc(steps.join(" → "))}</small></td><td>${esc(r.msp_check || "Not checked")}</td>` +
          `<td class="ad-camp">${esc(r.campaign || r.form || "")}<small>${esc(r.ad_name || r.form_detail || "")}</small></td></tr>`; }).join("")
      }</tbody></table></div>`;
    const d = $("adDlg"); if(!d.open) d.showModal();
  }

  render();
  load();
  setInterval(() => { if(!document.hidden) load(); }, 30*60e3);
})();
