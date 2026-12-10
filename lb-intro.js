/* BDR intro calls (Sales L10, Bookings tab), added 2026-12-10.
   The BDR intro call is the step before discovery: a lead books on the BDR calendar, n8n eb5OgsGOOKM0uvkp creates a deal in the
   HubSpot JF BDR Pipeline (Intro Call Booked → Held / No-show → Moved to AE (disco booked) or Disqualified / Long Term Nurture).
   Data: Supabase edge fn bdr-intro-report GET /state (jf-sso token, admin or "reporting" access): the pipeline's deals, live from
   HubSpot (5 min cache), plus what BDRs typed on their tracker (bdr_daily_entries.intro_booked).
   Loaded by reporting.html after lb-nav.js. Self-contained: follows the time bar (gP / gPrev / dl) and only shows on Bookings. */
(function(){
  if(window.JF_PAGE !== "reporting" || typeof gP !== "function") return;
  const API = "https://ottvswkgqohurzilfafu.supabase.co/functions/v1/bdr-intro-report";
  const DEMO = !!window.JF_DEMO;
  const $ = id => document.getElementById(id);
  const esc = s => String(s==null?"":s).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const tok = () => { try { return localStorage.getItem("jf_token"); } catch(e){ return null; } };
  const HS = id => `https://app.hubspot.com/contacts/1905790/record/0-3/${id}`;
  const REPS = ["Brandon","Issa","Former reps","Other"];
  const ST = {booked:"Still at Intro Call Booked", noshow:"No-show / reschedule", held:"Intro call held", ae:"Moved to AE (disco booked)", dq:"Disqualified", nurture:"Long Term Nurture", other:"Other stage"};
  const D = {deals:null, self:[], err:"", at:null};

  const css = document.createElement("style");
  css.textContent = `
  #inSec{margin:26px 0 8px}
  #inSec .in-head{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline}
  #inSec .in-head .ib-h{margin:0}
  #inSec .in-fresh{font-size:12px;color:var(--muted)}
  #inSec .in-note{color:var(--muted);font-size:13px;margin:4px 0 12px;max-width:90ch}
  #inSec .in-warn{background:color-mix(in srgb,var(--gold) 14%,transparent);border:1px solid color-mix(in srgb,var(--gold) 45%,transparent);border-radius:10px;padding:8px 12px;font-size:13px;margin:0 0 12px;max-width:90ch}
  #inSec td button.in-n,#inSec .ib-tile button.in-n{all:unset;cursor:pointer;border-bottom:1px dotted var(--muted)}
  #inSec .ib-tile button.in-n{border-bottom:0}
  #inSec td button.in-n:hover,#inSec .ib-tile button.in-n:hover{color:var(--gold)}
  #inSec tr.tot td{border-top:2px solid var(--line);font-weight:600}
  #inSec td.nil{color:var(--muted)}
  `;
  document.head.appendChild(css);

  const sec = document.createElement("div"); sec.id = "inSec"; sec.hidden = true;
  sec.innerHTML = `<div class="in-head"><div class="ib-h">BDR intro calls</div><span class="in-fresh" id="inFresh"></span></div>
    <p class="in-note">The step before discovery: a lead books a short intro call on the BDR calendar (round robin), the BDR qualifies them and, if they fit, books the discovery call with the AE. Each booking is a deal in the HubSpot <b>JF BDR Pipeline</b>. These calls are not in the discovery numbers above.</p>
    <div id="inWarn"></div>
    <div class="ib-tiles" id="inTiles"></div>
    <div class="table-wrap" id="inTbl"></div>
    <details class="how"><summary>How this is counted</summary><div>
      <b>Booked</b> = BDR pipeline deals created in the period (the day the call was booked). <b>BDRs logged</b> = the “Intro calls booked” number each BDR types on their tracker (Log a day); a dash means nobody filled it in. The two should match; when they don't, the HubSpot number is the record.<br>
      Everything else follows the calls whose <b>intro call date</b> fell in the period, up to yesterday (<b>Calls due</b>), and reads the deal's stage today: <b>Held</b> = Intro Call Held or Moved to AE. <b>Moved to AE</b> = Moved to AE (Disco Booked). <b>No-show</b> = No-Show / Reschedule Needed. <b>DQ / nurture</b> = Disqualified or Long Term Nurture. <b>Stage not updated</b> = the call date has passed but the deal still says Intro Call Booked, so we can't tell if it happened.<br>
      <b>Show rate</b> = held ÷ (held + no-shows), only over calls whose stage was updated. <b>Intro → AE</b> = moved to AE ÷ calls due. Test deals are left out. A deal belongs to its HubSpot owner; Erich's calls show as Former reps. Click any number to see the deals.
    </div></details>`;
  $("scSec").appendChild(sec);

  async function load(){
    try{
      let j;
      if(DEMO){ j = await (await fetch("demo-intro.json")).json(); }
      else {
        const res = await fetch(API+"/state", {headers:{Authorization:"Bearer "+tok()}, cache:"no-store"});
        j = await res.json().catch(()=>({}));
        if(!res.ok || j.ok===false) throw new Error(j.error || ("HTTP "+res.status));
      }
      D.deals = j.deals || []; D.self = j.self || []; D.at = j.refreshedAt || null;
    }catch(e){ D.err = "Could not load intro calls: "+e.message; D.deals = []; }
    render();
  }

  const yest = () => (typeof gYest==="function" ? gYest() : new Date(Date.now()-864e5).toISOString().slice(0,10));
  const inR = (d, p) => !!d && d >= p.start && d <= p.end;
  function tally(p){
    const y = yest(), endDue = p.end < y ? p.end : y;
    const pDue = {start:p.start, end:endDue};
    const T = {}; const mk = () => ({booked:[], due:[], held:[], noshow:[], ae:[], dq:[], stale:[], self:null});
    [...REPS, "Total"].forEach(r=>T[r] = mk());
    D.deals.forEach(d=>{
      const rows = [T[d.rep] || T.Other, T.Total];
      const add = k => rows.forEach(t=>t[k].push(d));
      if(inR(d.booked, p)) add("booked");
      if(endDue >= p.start && inR(d.call, pDue)){
        add("due");
        if(d.stage==="held" || d.stage==="ae") add("held");
        if(d.stage==="ae") add("ae");
        if(d.stage==="noshow") add("noshow");
        if(d.stage==="dq" || d.stage==="nurture") add("dq");
        if(d.stage==="booked") add("stale");
      }
    });
    D.self.forEach(s=>{
      if(!inR(s.day, p)) return;
      const t = T[s.rep] || T["Former reps"];
      t.self = (t.self||0) + (+s.n||0); T.Total.self = (T.Total.self||0) + (+s.n||0);
    });
    return T;
  }
  const showRate = t => (t.held.length + t.noshow.length) ? t.held.length/(t.held.length + t.noshow.length) : null;
  const aeRate = t => t.due.length ? t.ae.length/t.due.length : null;
  const pct = v => v==null ? "–" : Math.round(v*100)+"%";

  let CUR = null;   // {T, P, label}
  function render(){
    const on = (document.querySelector("#l10Tabs [aria-selected=true]")||{}).dataset?.t === "bk";
    sec.hidden = !on;
    if(!on) return;
    if(D.deals===null){ $("inTiles").innerHTML = `<p class="sc-note">Loading intro calls…</p>`; $("inTbl").innerHTML = ""; return; }
    if(D.err){ $("inTiles").innerHTML = `<p class="sc-note">${esc(D.err)}</p>`; $("inTbl").innerHTML = ""; $("inWarn").innerHTML = ""; return; }
    const p = gP(), pv = (typeof gCmpOn==="function" && gCmpOn()) ? gPrev() : null;
    const T = tally(p), V = pv ? tally(pv) : null;
    CUR = {T, label: p.label};
    const tot = T.Total, vt = V && V.Total;
    const cmp = (a, b, o) => (V && typeof dl==="function") ? dl(a, b, o) : "";
    const tile = (k, v, s, key, d) => `<div class="ib-tile"><div class="k">${k}</div><div class="v">${key?`<button class="in-n" data-r="Total" data-k="${key}">${v}</button>`:v}</div><div class="s">${s||""}</div>${d||""}</div>`;
    $("inTiles").innerHTML =
        tile("Intro calls booked", tot.booked.length, "new BDR pipeline deals", "booked", cmp(tot.booked.length, vt&&vt.booked.length))
      + tile("BDRs logged", tot.self==null?"–":tot.self, "typed on their tracker", null, tot.self!=null && vt && vt.self!=null ? cmp(tot.self, vt.self) : "")
      + tile("Calls due", tot.due.length, "intro call date in the period", "due", cmp(tot.due.length, vt&&vt.due.length))
      + tile("Held", tot.held.length, showRate(tot)==null ? "" : pct(showRate(tot))+" show rate (updated calls)", "held", cmp(tot.held.length, vt&&vt.held.length))
      + tile("Moved to AE", tot.ae.length, tot.due.length ? pct(aeRate(tot))+" of calls due" : "disco booked", "ae", cmp(tot.ae.length, vt&&vt.ae.length));
    const stale = tot.stale.length;
    $("inWarn").innerHTML = stale ? `<div class="in-warn"><b>${stale} of ${tot.due.length}</b> intro calls in this period still say <i>Intro Call Booked</i> in HubSpot after the call date, so held / no-show / moved to AE are undercounted until the BDRs move those deals. <button class="in-n" data-r="Total" data-k="stale" style="all:unset;cursor:pointer;text-decoration:underline">See them</button></div>` : "";
    const COLS = [["booked","Booked"],["self","BDRs logged"],["due","Calls due"],["held","Held"],["noshow","No-show"],["show","Show rate"],["ae","Moved to AE"],["conv","Intro → AE"],["dq","DQ / nurture"],["stale","Stage not updated"]];
    const cell = (t, v, r, k) => {
      if(k==="self") return t.self==null ? `<td class="nil">–</td>` : `<td>${t.self}${v && v.self!=null ? dl(t.self, v.self) : ""}</td>`;
      if(k==="show"){ const s = showRate(t); return `<td>${pct(s)}${s!=null?`<small>${t.held.length} of ${t.held.length+t.noshow.length}</small>`:""}${v && showRate(v)!=null && s!=null ? dl(s, showRate(v), {pct:true}) : ""}</td>`; }
      if(k==="conv"){ const s = aeRate(t); return `<td>${pct(s)}${s!=null?`<small>${t.ae.length} of ${t.due.length}</small>`:""}${v && aeRate(v)!=null && s!=null ? dl(s, aeRate(v), {pct:true}) : ""}</td>`; }
      const n = t[k].length, low = k==="noshow" || k==="stale";
      return `<td>${n ? `<button class="in-n" data-r="${esc(r)}" data-k="${k}">${n}</button>` : "0"}${v ? dl(n, v[k].length, low?{lower:true}:undefined) : ""}</td>`;
    };
    const reps = REPS.filter(r=>r!=="Other" || T.Other.booked.length || T.Other.due.length).filter(r=>r==="Brandon" || r==="Issa" || T[r].booked.length || T[r].due.length || T[r].self!=null);
    $("inTbl").innerHTML = `<table class="ib-tbl"><thead><tr><th></th>${COLS.map(c=>`<th>${c[1]}</th>`).join("")}</tr></thead><tbody>`
      + reps.map(r=>`<tr><td>${esc(r)}</td>${COLS.map(c=>cell(T[r], V&&V[r], r, c[0])).join("")}</tr>`).join("")
      + `<tr class="tot"><td>All BDRs</td>${COLS.map(c=>cell(tot, vt, "Total", c[0])).join("")}</tr></tbody></table>`;
    $("inFresh").textContent = D.at ? "Live from HubSpot, "+new Date(D.at).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"}) : "";
  }

  const NAMES = {booked:"Intro calls booked", due:"Intro calls due", held:"Intro calls held", noshow:"Intro call no-shows", ae:"Moved to AE (disco booked)", dq:"DQ'd or nurture", stale:"Stage not updated after the call"};
  const fmtD = s => { if(!s) return "no date"; const d = new Date(s+"T12:00:00"); return d.toLocaleDateString([], {month:"short", day:"numeric"}); };
  sec.addEventListener("click", e=>{
    const b = e.target.closest("button.in-n"); if(!b || !CUR) return;
    const t = CUR.T[b.dataset.r]; const list = (t && t[b.dataset.k]) || [];
    const who = b.dataset.r==="Total" ? "All BDRs" : b.dataset.r;
    $("dlgTitle").textContent = `${who}: ${NAMES[b.dataset.k]||""} (${list.length})`;
    $("dlgSub").textContent = CUR.label + " · BDR pipeline deals, stage as it is in HubSpot now";
    const rows = list.slice().sort((a,b)=>(b.call||"").localeCompare(a.call||""));
    $("dlgList").innerHTML = `<ul class="deal-list">${rows.length ? rows.map(d=>`<li class="deal"><div class="top"><span class="nm"><a href="${HS(d.id)}" target="_blank" rel="noopener">${esc(d.name)}</a></span><span>${esc(ST[d.stage]||d.stage)}</span></div>
        <div class="why">${esc(d.rep)} · booked ${fmtD(d.booked)} · intro call ${fmtD(d.call)}${d.utm?" · "+esc(d.utm):d.lead?" · "+esc(d.lead):""}</div></li>`).join("") : `<li class="deal empty">None</li>`}</ul>`;
    const dlg = $("dlg"); if(!dlg.open) dlg.showModal();
  });

  // re-render when the tab or the time bar changes
  const later = (()=>{ let q; return ()=>{ clearTimeout(q); q = setTimeout(render, 40); }; })();
  new MutationObserver(later).observe($("l10Tabs"), {attributes:true, subtree:true, attributeFilter:["aria-selected"]});
  ["gLabel","gPrevLbl"].forEach(id=>{ const el = $(id); if(el) new MutationObserver(later).observe(el, {childList:true, subtree:true, characterData:true}); });
  document.addEventListener("change", e=>{ if(e.target && /^g/.test(e.target.id||"")) later(); });
  render(); load();
})();
