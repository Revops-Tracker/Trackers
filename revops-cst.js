/* ---------- RevOps L10: CST RTB waterfall (2026-12-03) ----------
   Vianney 12-03: "build the same thing for CST so we have oversight from there, straight CST traffic and JF cross-seeds".
   Same idea as the JF RTB report (revops-rtb.js), for the CST engine (n8n YEHLHbBzOxln0sYw, Ali):
   companies the product team identified that are CST's to work -> reached the CST engine -> where they stood in the CST
   Service pipeline -> contacts verified (TVL) -> worked by a rep -> within 1 business day -> soft FTA / client meeting booked.
   Data: lb-auto GET /cst = Supabase cst_l10_payload() (refreshed daily: n8n gZFVkzX152rvAGc6 at 7:50, product hits at 7:30).
     hits [day, domain, streams, high intent, visitor confirmed, person email, first time, stage, business line, touch at,
           touch type, touched by, soft FTA booked day, client meeting booked day, first TVL-added day, queued day, left queue as, left day,
           HubSpot company id (12-08: the name links to the record)]
     src  [day, site jf|cst, domain, sources, flags, bridge gate, employees]  every CST-site company + every JF-site company the product scored not MSP.
     excl [day, domain, reason, detail, stream]  CST engine exclusions (cst_engine_exclusions, from 12-03).
          flags: 1 product MSP, 2 person email, 4 seen before, 8 already a product lead, 16 reached the CST engine,
          32 reached it as a JF cross-seed, 64 US/Canada, 128 elsewhere, 256 reached the JF engine as a CST cross-seed */
(function(){
"use strict";
const API = ((window.JF_CONFIG||{}).API_BASE||"").replace(/\/jf-sso$/, "/lb-auto");
const FROM = "2026-10-06", BOOK_DAYS = 90;   // first CST engine hit the payload covers (data from Oct 1)
const $ = id => document.getElementById(id);
if(!$("cstSec")) return;
const h = s => String(s??"").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const token = () => { try{ return localStorage.getItem("jf_token"); }catch(e){ return null; } };
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const F = { MSP:1, EMAIL:2, SEEN:4, LEAD:8, CST:16, XS:32, NA:64, OTH:128, JF:256 };

/* where the company stood in the CST Service pipeline on the hit day */
const STAGES = [
  {k:"net_new",         label:"Net new",                    route:true,  tip:"Not in HubSpot before the hit."},
  {k:"crm_no_deal",     label:"In HubSpot, no CST deal",    route:true,  tip:"Company in HubSpot with no CST Service pipeline deal before the hit."},
  {k:"cst_closed",      label:"Lost or DQ'd CST deal",      route:true,  tip:"Its last CST deal was lost or DQ'd before the hit."},
  {k:"cst_longterm",    label:"CST deal in Longterm",       route:true,  tip:"Its CST deal was parked in Longterm."},
  {k:"cst_open_intro",  label:"Soft FTA already booked",    route:false, tip:"An open intro deal (Introduction Booked or Intro No Show) before the hit. Left out of routable and booked."},
  {k:"cst_open_client", label:"Client meeting already booked", route:false, tip:"An open client-meeting deal before the hit. Left out of routable and booked."},
  {k:"cst_won",         label:"Won CST deal",               route:false, tip:"Won before the hit. Left out."},
  {k:"",                label:"Not checked yet",            route:false, tip:"The 7:50 job hasn't looked it up yet."},
];
const SK = Object.fromEntries(STAGES.map(s=>[s.k, s]));
const STREAM = { cst_rtb:"CST site", jf_cross_seed_standard:"JF cross-seed · standard", jf_cross_seed_high:"JF cross-seed · high intent" };
/* 12-03 (Vianney: "be specific in what's been excluded ... not that they didn't reach, but that they were actively excluded"):
   why a CST prospect never reached the CST engine. Bridge rules (n8n tchdb48F6TpJ4081) come from rtb_src_hits.gate; engine stops
   come from cst_engine_exclusions (logged from Dec 3). Order = which reason wins when a company has several in the period. */
const WHY = [
  {k:"eng",  l:"Sent to the CST engine, excluded there", tip:"The bridge sent it; the CST engine stopped it on purpose before logging it (reason below)."},
  {k:"unk",  l:"Sent to the CST engine, no reason recorded", tip:"The bridge sent it and the engine didn't log it. Engine exclusions are only recorded from Dec 3, so older ones show here."},
  {k:"lead", l:"Already a lead in the product DB", tip:"The bridge never re-sends a company already in the product leads table (no repeat-visit path for non-MSPs)."},
  {k:"jf_not_directory", l:"JF-site visit, not a directory page", tip:"The bridge only cross-seeds JF-site non-MSP visits to directory pages (top-managed-…)."},
  {k:"no_email_client_lp", l:"No email · on a client's landing page", tip:"Company-only hits on a client LP (/lp/client/page) are left out."},
  {k:"no_email_not_buying_page", l:"No email · not a buying page", tip:"Company-only hits must be on a CST buying page: /it-services/, contact, pricing, quote, assessment, get-started, /lp/ or the homepage."},
  {k:"no_email_geo", l:"No email · outside US/Canada", tip:"Company-only hits must be US/Canada (or unknown country)."},
  {k:"no_email_size", l:"No email · outside 20–500 employees", tip:"Company-only hits must have 20 to 500 employees."},
  {k:"no_email_no_size", l:"No email · employee count unknown", tip:"Company-only hits with no employee count fail the 20–500 check."},
];
const WK = Object.fromEntries(WHY.map(w=>[w.k, w]));
const ENG = { no_domain:"No domain", wrong_country:"Visitor outside US/Canada", jf_client:"Already a JF client", msp_to_jf:"Scored MSP, handed to JF",
  perm_excluded:"Permanently excluded in HubSpot", size_geo:"Outside 20–500 employees or US/Canada", business_line_jf:"Company belongs to JF",
  enrich_timeout:"Size/location lookup timed out", non_icp_title:"Title not ICP: company routed, no contact created" };
const PRE_LOG = new Set(["no_domain","wrong_country","jf_client","msp_to_jf"]);              // stops before the engine logs the hit
const POST_LOG = new Set(["perm_excluded","size_geo","business_line_jf","enrich_timeout"]);  // logged, then stopped: not routable
const exFor = (dom, a, b, set) => ((S.data.ex.get(dom))||[]).filter(e=>e.d >= a && e.d <= b && (!set || set.has(e.reason)));
const S = { data:null, view:"week", site:"all", idx:0, open:null, err:"", secOpen:{}, fam:null };   // 12-08: opens on this week (so far), like the JF report

/* ---------- dates + business time (Toronto, 9-6 weekdays) ---------- */
const d2s = d => d.getUTCFullYear()+"-"+String(d.getUTCMonth()+1).padStart(2,"0")+"-"+String(d.getUTCDate()).padStart(2,"0");
const s2d = s => new Date(Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10)));
const add = (s,n) => { const d = s2d(s); d.setUTCDate(d.getUTCDate()+n); return d2s(d); };
const lbl = s => s ? MON[+s.slice(5,7)-1]+" "+(+s.slice(8,10)) : "";
const torNow = () => new Date().toLocaleDateString("en-CA", {timeZone:"America/Toronto"});
const days = (a,b) => Math.round((s2d(b)-s2d(a))/864e5);
const etDay = t => t ? new Intl.DateTimeFormat("en-CA", {timeZone:"America/Toronto"}).format(new Date(t)) : "";   // 12-09: Toronto date of a timestamp
const TZF = new Intl.DateTimeFormat("en-US", {timeZone:"America/Toronto", hour12:false, year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", weekday:"short"});
function tor(ms){ const o = {}; TZF.formatToParts(new Date(ms)).forEach(p=>o[p.type]=p.value); return {day:o.year+"-"+o.month+"-"+o.day, mins:(+o.hour%24)*60 + +o.minute}; }
const OPEN = 9*60, CLOSE = 18*60;
function bizMins(a, b){
  if(!(b > a)) return 0;
  const A = tor(a), B = tor(b); let total = 0;
  for(let d = A.day; d <= B.day; d = add(d,1)){
    const wd = s2d(d).getUTCDay(); if(wd===0 || wd===6) continue;
    const s = Math.max(OPEN, d===A.day ? A.mins : 0), e = Math.min(CLOSE, d===B.day ? B.mins : 24*60);
    if(e > s) total += e - s;
    if(days(A.day, d) > 120) break;
  }
  return total;
}
const fmtBiz = m => m==null ? "–" : m < 60 ? Math.round(m)+" min" : m < 9*60 ? (Math.round(m/6)/10)+" h" : (Math.round(m/54)/10)+" days";
const median = a => { if(!a.length) return null; const s = a.slice().sort((x,y)=>x-y), m = s.length>>1; return s.length%2 ? s[m] : (s[m-1]+s[m])/2; };
const pct = (a,b) => b ? Math.round(100*a/b)+"%" : "–";
const UNIT = () => ({week:"week", month:"month", quarter:"quarter"})[S.view];

function periods(){
  const today = torNow(), out = [];
  if(S.view==="week"){
    let mon = add(today, -((s2d(today).getUTCDay()+6)%7));
    while(add(mon,6) >= FROM){ const end = add(mon,6); out.push({start:mon, end, label:"Week of "+lbl(mon)+(end>=today?" (so far)":"")}); mon = add(mon,-7); }
  } else if(S.view==="month"){
    let y = +today.slice(0,4), m = +today.slice(5,7);
    while(true){ const start = y+"-"+String(m).padStart(2,"0")+"-01", end = d2s(new Date(Date.UTC(y, m, 0))); if(end < FROM) break;
      out.push({start, end, label:MON[m-1]+" "+y+(end>=today?" (so far)":"")+(start<FROM?" (from Oct 6)":"")}); m--; if(!m){ m = 12; y--; } }
  } else {
    let y = +today.slice(0,4), q = Math.floor((+today.slice(5,7)-1)/3);
    while(true){ const start = y+"-"+String(q*3+1).padStart(2,"0")+"-01", end = d2s(new Date(Date.UTC(y, q*3+3, 0))); if(end < FROM) break;
      out.push({start, end, label:"Q"+(q+1)+" "+y+(end>=today?" (so far)":"")+(start<FROM?" (from Oct 6)":"")}); q--; if(q<0){ q = 3; y--; } }
  }
  return out;
}
const isCstStream = c => c.streams.has("cst_rtb");
const siteOk = c => S.site==="all" || (S.site==="cst" ? isCstStream(c) : !isCstStream(c));

/* ---------- inside the CST engine: one line per company, its first hit in the period ---------- */
function cohort(p){
  const by = new Map();
  S.data.hits.forEach(x=>{
    if(x.d < p.start || x.d > p.end) return;
    let c = by.get(x.dom);
    if(!c){ c = {...x, first:x.d, streams:new Set(), hits:0}; by.set(x.dom, c); }
    c.hits++; x.streams.forEach(s=>c.streams.add(s));
    c.high = c.high || x.high; c.vc = c.vc || x.vc; c.email = c.email || x.email;
    if(!c.touch && x.touch){ c.touch = x.touch; c.ttype = x.ttype; c.tby = x.tby; }
    ["intro","client","tvl","handed","queued"].forEach(k=>{ if(x[k] && (!c[k] || x[k] < c[k])) c[k] = x[k]; });
    if(!c.leftAs && x.leftAs) c.leftAs = x.leftAs;
  });
  const all = [...by.values()].filter(siteOk), now = Date.now();
  all.forEach(c=>{
    const st = SK[c.stage||""] || SK[""];
    c.stop = exFor(c.dom, c.first, p.end, POST_LOG)[0] || null;      // engine logged it, then excluded it on purpose
    c.noIcp = exFor(c.dom, c.first, p.end, new Set(["non_icp_title"])).length > 0;
    c.route = st.route && !c.stop;
    c.hitMs = Date.parse(c.at || (c.first+"T12:00:00-05:00"));
    c.touchMs = c.touch ? Date.parse(c.touch) : null;
    c.biz = c.touchMs ? bizMins(c.hitMs, c.touchMs) : null;
    c.bizOpen = c.touchMs ? null : bizMins(c.hitMs, now);
    c.fast = c.biz != null && c.biz <= 9*60;
    c.dueYet = c.touchMs != null || c.bizOpen > 9*60;
    const win = d => d && d >= c.first && days(c.first, d) <= BOOK_DAYS;
    c.introOk = win(c.intro); c.clientOk = win(c.client);
  });
  const act = all.filter(c=>c.route);
  return { all, act, notRoute:all.filter(c=>!c.route && !c.stop), stopped:all.filter(c=>c.stop), noIcp:all.filter(c=>c.noIcp), tvl:act.filter(c=>c.tvl), queued:act.filter(c=>c.queued && !c.tvl),
    worked:act.filter(c=>c.touchMs), due:act.filter(c=>c.dueYet), fast:act.filter(c=>c.fast),
    intro:act.filter(c=>c.introOk), client:act.filter(c=>c.clientOk), booked:act.filter(c=>c.introOk || c.clientOk) };
}
/* ---------- 12-09: handed over this period = contacts verified (TVL digest) in the period, whatever week the visit was ---------- */
function handedIn(p){
  const by = new Map();
  S.data.hits.forEach(x=>{
    if(!x.handed || x.handed < p.start || x.handed > p.end) return;
    let c = by.get(x.dom);
    if(!c){ c = {dom:x.dom, handed:x.handed, first:x.d, last:x.d, streams:new Set(), touch:null, tby:null, ttype:null}; by.set(x.dom, c); }
    x.streams.forEach(s=>c.streams.add(s));
    if(x.handed < c.handed) c.handed = x.handed;
    if(x.d < c.first) c.first = x.d; if(x.d > c.last) c.last = x.d;
    if(x.touch && (!c.touch || x.touch < c.touch)){ c.touch = x.touch; c.tby = x.tby; c.ttype = x.ttype; }
  });
  const L = [...by.values()].filter(siteOk);
  L.forEach(c=>{ c.lag = days(c.last, c.handed); c.after = !!(c.touch && etDay(c.touch) >= c.handed); });
  return { L, old:L.filter(c=>c.last < p.start), worked:L.filter(c=>c.after), oldest:L.reduce((a, c)=>!a || c.first < a ? c.first : a, null),
    slow:L.filter(c=>c.lag > 3) };
}
function listHandedHtml(list){
  if(!list || !list.length) return '<div class="wf-list"><p class="wf-none">None</p></div>';
  const L = list.slice().sort((a,b)=>a.handed<b.handed?1:a.handed>b.handed?-1:a.last<b.last?-1:a.last>b.last?1:a.dom<b.dom?-1:1), CAP = 500;
  return '<div class="wf-list"><table class="wf-tbl small"><thead><tr><th>Company</th><th>Handed over</th><th>Website visit</th><th>Days waiting</th><th>Worked since handover</th></tr></thead><tbody>'+
    L.slice(0, CAP).map(c=>'<tr><td>'+hsCo(c.dom)+'</td><td>'+lbl(c.handed)+'</td><td>'+(c.first===c.last ? lbl(c.last) : lbl(c.first)+' to '+lbl(c.last))+'</td>'+
      '<td>'+(c.lag > 3 ? '<span class="warn">'+c.lag+'</span>' : c.lag)+'</td>'+
      '<td>'+(c.after ? h(c.ttype)+' by '+h(c.tby||"?")+' · '+lbl(etDay(c.touch)) : '<span class="warn">not yet</span>')+'</td></tr>').join("")+
    '</tbody></table>'+(L.length > CAP ? '<p class="wf-none">Showing the latest '+CAP+' of '+L.length.toLocaleString("en-US")+'.</p>' : '')+'</div>';
}
/* ---------- before the CST engine: every company the product identified that is CST's to work ---------- */
function srcCohort(p){
  const by = new Map();
  S.data.src.forEach(r=>{
    if(r.d < p.start || r.d > p.end) return;
    if(S.site==="cst" && r.site!=="cst") return;
    if(S.site==="jf" && r.site!=="jf") return;
    let c = by.get(r.dom);
    if(!c){ c = {dom:r.dom, first:r.d, last:r.d, f0:r.f, f:0, sites:new Set(), srcs:new Set(), gates:new Set(), emp:0, days:0}; by.set(r.dom, c); }
    c.days++; c.f |= r.f; c.sites.add(r.site); r.srcs.forEach(s=>c.srcs.add(s));
    if(r.gate) c.gates.add(r.gate); if(r.emp > c.emp) c.emp = r.emp;
    if(r.d < c.first){ c.first = r.d; c.f0 = r.f; }
    if(r.d > c.last) c.last = r.d;
  });
  const all = [...by.values()];
  all.forEach(c=>{
    c.msp = !!(c.f & F.MSP) && c.sites.has("cst");   // a JF-site MSP is JF's (only JF-site non-MSPs are in this list)
    c.seen = !!(c.f0 & F.SEEN); c.lead = !!(c.f0 & F.LEAD); c.emailP = !!(c.f & F.EMAIL);
    c.reached = !!(c.f & F.CST); c.viaXs = !!(c.f & F.XS); c.toJf = !!(c.f & F.JF);
    c.why = null; c.eng = null;
    if(!c.msp && !c.reached){
      if(c.gates.has("email") || c.gates.has("fit")){
        c.eng = exFor(c.dom, add(c.first,-1), add(c.last,3), PRE_LOG)[0] || null;
        c.why = c.eng ? "eng" : "unk";
      } else c.why = WHY.slice(2).find(w=>c.gates.has(w.k))?.k || "unk";
    }
  });
  const pros = all.filter(c=>!c.msp), msp = all.filter(c=>c.msp), out = pros.filter(c=>!c.reached);
  const byWhy = Object.fromEntries(WHY.map(w=>[w.k, out.filter(c=>c.why===w.k)]));
  return { all, msp, mspToJf:msp.filter(c=>c.toJf), pros, seen:all.filter(c=>c.seen), out, byWhy,
    excluded:out.filter(c=>c.why!=="unk"), reached:pros.filter(c=>c.reached) };
}

/* ---------- render ----------
   12-08 (Vianney: "make sure the graphics match what we're doing on the JF side, and it's just easy to understand"):
   same layout as the JF RTB report: tiles, then folds with a one-line answer each (only "Inside the CST engine" starts open);
   website -> engine as flow cards, the engine as one column per step, exclusions as a donut of plain families,
   one card per rep. Company names open the HubSpot company record. */
const num = n => n==null ? "–" : typeof n==="number" ? n.toLocaleString("en-US") : h(n);
const BOOKED_STAGES = new Set(["cst_open_intro","cst_open_client","cst_won"]);
function render(){
  const body = $("csBody");
  if(S.err){ body.innerHTML = '<div class="wf-empty"><b>Could not load the CST numbers.</b>'+h(S.err)+'</div>'; return; }
  if(!S.data){ body.innerHTML = '<div class="wf-empty"><b>Loading the CST report…</b></div>'; return; }
  const P = periods(); S.idx = Math.min(Math.max(S.idx,0), P.length-1);
  const p = P[S.idx]; $("csPeriod").textContent = p.label;
  $("csPrev").disabled = S.idx >= P.length-1; $("csNext").disabled = S.idx <= 0;
  const x = cohort(p), y = srcCohort(p), hd = handedIn(p);
  const med = median(x.worked.map(c=>c.biz));
  const fastBase = x.due.length, notChecked = x.notRoute.filter(c=>!BOOKED_STAGES.has(c.stage));   // not checked yet, or the lookup failed
  const tiles = [
    {n:y.pros.length.toLocaleString("en-US"), l:"CST prospects identified", s:"companies the product team scored not MSP"+(S.site!=="jf" && y.msp.length ? " · "+y.msp.length+" CST-site MSPs go to JF" : "")},
    {n:pct(y.reached.length, y.pros.length), l:"Reached the CST engine", s:y.reached.length+" of "+y.pros.length+" prospects", tone:y.pros.length ? (y.reached.length/y.pros.length >= .9 ? "ahead" : "behind") : ""},
    {n:pct(x.worked.length, x.act.length), l:"Worked by a rep", s:x.worked.length+" of "+x.act.length+" routable", tone:x.act.length ? (x.worked.length/x.act.length >= .8 ? "ahead" : "behind") : ""},
    {n:pct(x.fast.length, fastBase), l:"Worked within 1 business day", s:fastBase ? x.fast.length+" of "+fastBase+" past their first business day" : "none due yet", tone:fastBase ? (x.fast.length/fastBase >= .8 ? "ahead" : "behind") : ""},
    {n:med==null ? "–" : fmtBiz(med), l:"Median time to first touch", s:"business time, 9 to 6 ET, weekdays"},
    {n:pct(x.booked.length, x.act.length), l:"Hit → meeting booked", s:x.intro.length+" soft FTAs, "+x.client.length+" client meetings (within 90 days)"},
  ];
  const sec = (k, title, line, html) => { const open = k in S.secOpen ? S.secOpen[k] : k === "engine";
    return '<details class="wf-sec" data-sec="'+k+'"'+(open ? " open" : "")+'><summary><span class="wf-sec-t">'+h(title)+'</span>'+(line ? '<span class="wf-sec-s">'+line+'</span>' : "")+'</summary><div class="wf-sec-b">'+html+'</div></details>'; };

  /* ---------- 1. from the website to the CST engine: flow cards ---------- */
  const card = (k, n, title, lines, tone) => '<div class="wf-fc'+(tone ? " "+tone : "")+'">'+
    '<button type="button" class="wf-fcbtn" data-step="'+k+'" aria-expanded="'+(S.open===k)+'">'+
    '<span class="wf-fcn">'+num(n)+'</span><span class="wf-fct">'+h(title)+'</span>'+
    lines.filter(Boolean).map(l=>'<span class="wf-fcs">'+h(l)+'</span>').join("")+'</button></div>';
  const arrow = t => '<div class="wf-arr"><span>'+h(t)+'</span></div>';
  const nCst = y.all.filter(c=>c.sites.has("cst")).length, nJf = y.all.length - nCst;
  const lost = y.out.length, unk = y.byWhy.unk.length;
  const flowLists = {fco:y.all, fpros:y.pros, freach:y.reached, fmsp:y.msp};
  const flowHtml = '<div class="wf-flow n3">'+
    card("fco", y.all.length, "Companies identified", [
      S.site==="all" ? "CST site "+nCst.toLocaleString("en-US")+" · JF site (not MSP) "+nJf.toLocaleString("en-US") : S.site==="cst" ? "On cloudsecuretech.com" : "On jumpfactor.net, scored not MSP",
      y.seen.length.toLocaleString("en-US")+" had visited on an earlier day",
      "JF-site MSPs are JF's and are left out"])+
    arrow(S.site!=="jf" && y.msp.length ? y.msp.length+" MSPs: JF's to work, sent to JF as cross-seeds" : "all scored not MSP")+
    card("fpros", y.pros.length, "CST prospects", [pct(y.pros.length, y.all.length)+" of the companies, scored not MSP by the product"])+
    arrow(lost ? (lost-unk)+" excluded on purpose (see Excluded, and why)"+(unk ? " · "+unk+" with no reason" : "") : "every prospect reached the engine")+
    card("freach", y.reached.length, "Reached the CST engine", [pct(y.reached.length, y.pros.length)+" of the prospects, logged within 3 days of the hit",
      y.reached.filter(c=>c.viaXs).length ? y.reached.filter(c=>c.viaXs).length+" of them as JF cross-seeds" : ""],
      y.pros.length ? (y.reached.length/y.pros.length >= .9 ? "ahead" : "behind") : "")+
    '</div>'+(flowLists[S.open] ? '<div class="wf-card wf-panel">'+listSrcHtml(flowLists[S.open])+'</div>' : "");

  /* ---------- 2. inside the CST engine: one column per step ---------- */
  const steps = [
    {k:"recv",   short:"Logged by the CST engine", n:x.all.length, list:x.all, l:"Companies logged by the CST engine",
      sub:Object.keys(STREAM).map(k=>{ const n = x.all.filter(c=>c.streams.has(k)).length; return n ? STREAM[k]+" "+n : ""; }).filter(Boolean).join(" · ")},
    {k:"act",    short:"Routable to a rep", n:x.act.length, of:x.all.length, oft:"logged", list:x.act, l:"Routable to a rep",
      sub:(x.all.length-x.act.length)+" not routable: already booked or won, excluded by the engine, or not checked yet (see Excluded, and why)"+(x.noIcp.length ? " · "+x.noIcp.length+" routed without a contact (title not ICP)" : "")},
    {k:"tvl",    short:"Contacts verified (TVL)", n:x.tvl.length, of:x.act.length, oft:"routable", list:x.tvl, l:"Contacts verified (TVL)",
      sub:[x.tvl.filter(c=>!c.handed).length ? x.tvl.filter(c=>!c.handed).length+" verified but not sent to the rep yet" : "", x.queued.length ? x.queued.length+" queued for TVL, not verified yet" : ""].filter(Boolean).join(" · ") || "TVL Done after the hit"},
    {k:"worked", short:"Worked by a rep", n:x.worked.length, of:x.act.length, oft:"routable", list:x.worked, l:"Worked (call, email or meeting after the hit)",
      sub:(x.act.length-x.worked.length)+" with no touch yet", warn:x.act.length-x.worked.length},
    {k:"fast",   short:"Worked within 1 business day", n:x.fast.length, of:fastBase, oft:"due", list:x.fast, l:"Worked within 1 business day",
      sub:"of the "+fastBase+" routable companies whose first business day has passed"},
    {k:"booked", short:"Meeting booked", n:x.booked.length, of:x.act.length, oft:"routable", list:x.booked, l:"Meeting booked after the hit (within 90 days)",
      sub:x.intro.length+" soft FTAs, "+x.client.length+" client meetings"},
  ];
  const fmax = Math.max(1, ...steps.map(s=>s.n||0));
  let big = null;
  steps.forEach((s, i)=>{ if(!i || !s.of || s.k==="fast" || s.k==="booked" || s.k==="tvl") return; const r = s.n/s.of; if(!big || r < big.r) big = {s, r, lost:s.of-s.n}; });
  const fsel = steps.find(s=>s.k===S.open);
  const funHtml = (big && big.r < .6 ? '<p class="wf-callout"><b>Biggest drop: '+h(big.s.short.toLowerCase())+'.</b> '+big.lost+' of '+big.s.of+' '+h(big.s.oft)+' companies '+
      (big.s.k==="worked" ? "have no call, email or meeting from a rep yet." : "stop at this step.")+'</p>' : '')+
    '<div class="wf-card wf-funcard"><div class="wf-fun n6">'+steps.map(s=>{
      const hp = Math.max(1.5, 100*(s.n||0)/fmax), isBig = big && big.s===s && big.r < .6;
      return '<button type="button" class="wf-fcol'+(isBig ? " big" : "")+'" data-step="'+s.k+'" aria-expanded="'+(S.open===s.k)+'" title="'+h(s.l+(s.sub ? ". "+s.sub : ""))+'">'+
        '<span class="wf-fval">'+num(s.n)+'</span><span class="wf-fbar"><span style="height:'+hp.toFixed(1)+'%"></span></span>'+
        '<span class="wf-flab">'+h(s.short)+'</span><span class="wf-fpct">'+(s.of!=null ? pct(s.n, s.of)+" of "+h(s.oft) : "all companies")+'</span></button>'; }).join("")+'</div>'+
    (fsel ? '<div class="wf-fsel"><b>'+h(fsel.l)+'</b>'+(fsel.sub ? '<small class="'+(fsel.warn ? "warn" : "")+'">'+h(fsel.sub)+'</small>' : "")+'</div>'+listHtml(fsel.list)
      : '<p class="wf-fhint">Click a column to see its companies.</p>')+'</div>';

  // 12-09: handovers in the period, whatever week the visit was (a backlog release lands here, not in this week's funnel)
  const hdHtml = '<div class="wf-card wf-handcard"><button type="button" class="wf-hand" data-step="handed" aria-expanded="'+(S.open==="handed")+'">'+
      '<span class="wf-handn">'+num(hd.L.length)+'</span><span class="wf-handt"><b>Handed over to reps in this period</b>'+
      '<small>Contacts verified (TVL) and sent to a rep, counted on the handover day, whatever week the website visit was.'+
      (hd.L.length ? ' '+hd.old.length+' of them visited before this period'+(hd.oldest ? ' (oldest visit '+lbl(hd.oldest)+')' : '')+
        ' · '+hd.slow.length+' waited more than 3 days for verification · '+hd.worked.length+' worked since the handover.' : '')+'</small></span></button>'+
    (S.open==="handed" ? listHandedHtml(hd.L) : '')+'</div>';

  /* ---------- 3. excluded, and why: every company that didn't reach a rep, before or inside the engine ---------- */
  const R = [];   // {k, l, sub, L, src}
  const push = (k, l, sub, L, src) => { if(L.length) R.push({k, l, sub, L, src}); };
  WHY.forEach(w=>{ if(w.k==="eng"){
      const by = {}; y.byWhy.eng.forEach(c=>{ const r = c.eng.reason; (by[r] = by[r] || []).push(c); });
      Object.keys(by).forEach(r=>push("b:"+r, (ENG[r]||r)+" (before logging)", "Sent by the bridge; the CST engine stopped it before logging the hit.", by[r], true));
    } else push("b:"+w.k, w.l, w.tip, y.byWhy[w.k], true); });
  const byStop = {}; x.stopped.forEach(c=>{ const r = c.stop.reason; (byStop[r] = byStop[r] || []).push(c); });
  Object.keys(byStop).forEach(r=>push("e:"+r, ENG[r]||r, "Logged by the CST engine, then stopped on purpose.", byStop[r], false));
  ["cst_open_intro","cst_open_client","cst_won"].forEach(k=>push("s:"+k, SK[k].label, SK[k].tip, x.notRoute.filter(c=>c.stage===k), false));
  push("s:none", "HubSpot stage not checked yet", "The 7:50 job hasn't looked the company up yet (or the lookup failed and is retried tomorrow).", notChecked, false);
  const FAM = [
    {k:"fbook", l:"Already booked or a client", keys:["s:cst_open_intro","s:cst_open_client","s:cst_won"], c:"var(--c-work)"},
    {k:"fpage", l:"Not a buying visit, or already a lead", keys:["b:lead","b:jf_not_directory","b:no_email_client_lp","b:no_email_not_buying_page"], c:"var(--c-msp)"},
    {k:"ffit",  l:"Outside 20–500 employees or US/Canada", keys:["b:no_email_geo","b:no_email_size","b:no_email_no_size","b:size_geo","e:size_geo","b:wrong_country","e:wrong_country"], c:"var(--c-reach)"},
    {k:"fjf",   l:"JF's company or a JF client", keys:["b:msp_to_jf","e:msp_to_jf","b:jf_client","e:jf_client","b:business_line_jf","e:business_line_jf"], c:"var(--c-book)"},
    {k:"fhs",   l:"Excluded in HubSpot, or lookup failed", keys:null, c:"var(--c-fast)"},
    {k:"fwait", l:"No reason recorded, or not checked yet", keys:["b:unk","s:none"], c:"var(--fill-soft)", warn:true},
  ];
  const named = new Set(FAM.flatMap(f=>f.keys||[]));
  FAM.forEach(f=>{ f.R = R.filter(r=>f.keys ? f.keys.includes(r.k) : !named.has(r.k)); f.n = f.R.reduce((a, r)=>a + r.L.length, 0); });
  if(S.fam && !FAM.some(f=>f.k===S.fam && f.n)) S.fam = null;
  const famOn = FAM.filter(f=>f.n), famTot = famOn.reduce((a, f)=>a + f.n, 0);
  const nBefore = y.out.length, nInside = x.all.length - x.act.length;
  const donut = () => { const RR = 62, C = 2*Math.PI*RR; let off = 0;
    const segs = famOn.map(f=>{ const len = C*f.n/famTot, gap = famOn.length > 1 ? Math.min(2.5, len/3) : 0;
      const el = '<circle class="wf-dseg'+(S.fam===f.k ? " on" : "")+'" data-fam="'+f.k+'" r="'+RR+'" cx="80" cy="80" fill="none" stroke="'+f.c+'" stroke-width="'+(S.fam===f.k ? 30 : 24)+'" stroke-dasharray="'+(len-gap).toFixed(2)+' '+(C-len+gap).toFixed(2)+'" stroke-dashoffset="'+(-off).toFixed(2)+'" transform="rotate(-90 80 80)"><title>'+h(f.l+": "+f.n+" ("+pct(f.n, famTot)+")")+'</title></circle>';
      off += len; return el; }).join("");
    return '<svg class="wf-donut" viewBox="0 0 160 160" role="img" aria-label="'+h(famOn.map(f=>f.l+" "+f.n).join(", "))+'">'+segs+
      '<text x="80" y="80" text-anchor="middle" class="wf-dn">'+famTot+'</text><text x="80" y="98" text-anchor="middle" class="wf-ds">never reached a rep</text></svg>'; };
  const famSel = FAM.find(f=>f.k===S.fam);
  const exRow = r => { const k = "x:"+r.k, open = S.open===k, w = Math.max(2, Math.round(100*r.L.length/Math.max(1, famSel.n)));
    return '<li class="wf-step sub"><button type="button" class="wf-stepbtn" data-step="'+h(k)+'" aria-expanded="'+open+'">'+
      '<span class="wf-l">'+h(r.l)+'<small>'+h((r.src ? "Before the CST engine. " : "Inside the CST engine. ")+r.sub)+'</small></span>'+
      '<span class="wf-bar"><span style="width:'+w+'%"></span></span><span class="wf-n">'+r.L.length+'<small>'+pct(r.L.length, famTot)+'</small></span></button>'+
      (open ? (r.src ? listSrcHtml(r.L) : listHtml(r.L)) : "")+'</li>'; };
  const exHtml = '<div class="wf-card wf-excard">'+(famTot ? '<div class="wf-exgrid">'+donut()+
      '<div><p class="wf-exhead">'+famTot+' companies never reached a rep: '+nBefore+' stopped before the CST engine (of '+y.pros.length+' prospects), '+nInside+' inside it (of '+x.all.length+' logged). Click a reason to see the companies.</p><div class="wf-famlist">'+
      FAM.map(f=>'<button type="button" class="wf-fam" data-fam="'+f.k+'" aria-expanded="'+(S.fam===f.k)+'"'+(f.n ? "" : " disabled")+'><i style="background:'+f.c+'"></i><span>'+h(f.l)+
        (f.n ? '<small>'+h(f.R.map(r=>r.l+" "+r.L.length).join(" · "))+'</small>' : "")+'</span><b'+(f.warn && f.n ? ' class="warn"' : "")+'>'+f.n+'</b><em>'+pct(f.n, famTot)+'</em></button>').join("")+'</div></div></div>'
      : '<p class="wf-fhint">Every CST prospect reached the engine and every company it logged was routable.</p>')+
    (famSel ? '<ol class="wf-steps wf-famrows">'+famSel.R.map(exRow).join("")+'</ol>' : "")+'</div>';
  const famLine = famOn.slice().sort((a, b)=>b.n-a.n).slice(0, 3).map(f=>h(f.l)+" "+f.n).join(" · ");

  /* ---------- 4. who is working the leads: one card per rep (whoever made the first touch) ---------- */
  const REPST = [
    {l:"Within 1 business day", c:"var(--c-work)", f:c=>c.fast},
    {l:"Later than 1 business day", c:"var(--c-msp)", f:c=>c.touchMs && !c.fast},
  ];
  const who = new Map(); x.worked.forEach(c=>{ const k = c.tby || "Unknown owner"; (who.get(k) || who.set(k, []).get(k)).push(c); });
  const repKeys = [...who.keys()].sort((a,b)=>who.get(b).length-who.get(a).length);
  const waiting = x.act.filter(c=>!c.touchMs), waitDue = waiting.filter(c=>c.dueYet);
  const howTxt = L => ["call","email","meeting"].map(t=>{ const n = L.filter(c=>c.ttype===t).length; return n ? n+" "+t+(n>1?"s":"") : ""; }).filter(Boolean).join(", ");
  const repCard = k => { const L = who.get(k);
    return '<button type="button" class="wf-rep" data-step="rep:'+h(k)+'" aria-expanded="'+(S.open==="rep:"+k)+'">'+
      '<span class="wf-repn">'+h(k)+'</span><span class="wf-reps">'+howTxt(L)+' · median '+fmtBiz(median(L.map(c=>c.biz)))+'</span>'+
      '<span class="wf-repbig"><b>'+L.length+'</b> first touch'+(L.length===1 ? "" : "es")+' <small>'+pct(L.length, x.act.length)+' of routable</small></span>'+
      '<span class="wf-stack" role="img" aria-label="'+h(REPST.map(s=>s.l+" "+L.filter(s.f).length).join(", "))+'">'+REPST.map(s=>{ const n = L.filter(s.f).length; return n ? '<span style="flex:'+n+';background:'+s.c+'" title="'+h(s.l+": "+n)+'"></span>' : ""; }).join("")+'</span>'+
      '<span class="wf-repk">'+REPST.map(s=>{ const n = L.filter(s.f).length; return n ? '<span><i style="background:'+s.c+'"></i>'+h(s.l)+' <b>'+n+'</b></span>' : ""; }).join("")+'</span></button>'; };
  const waitCard = waiting.length ? '<button type="button" class="wf-rep" data-step="rep:__wait" aria-expanded="'+(S.open==="rep:__wait")+'">'+
      '<span class="wf-repn">Not worked yet</span><span class="wf-reps">Routable, no call, email or meeting after the hit</span>'+
      '<span class="wf-repbig"><b class="warn">'+waiting.length+'</b> of '+x.act.length+' routable <small>'+pct(waiting.length, x.act.length)+'</small></span>'+
      '<span class="wf-stack" role="img" aria-label="'+h("Past their first business day "+waitDue.length+", still inside it "+(waiting.length-waitDue.length))+'">'+
        (waitDue.length ? '<span style="flex:'+waitDue.length+';background:var(--behind)" title="Past their first business day: '+waitDue.length+'"></span>' : "")+
        (waiting.length-waitDue.length ? '<span style="flex:'+(waiting.length-waitDue.length)+';background:var(--fill-soft)" title="Still inside their first business day: '+(waiting.length-waitDue.length)+'"></span>' : "")+'</span>'+
      '<span class="wf-repk">'+(waitDue.length ? '<span><i style="background:var(--behind)"></i>Past their first business day <b>'+waitDue.length+'</b></span>' : "")+
        (waiting.length-waitDue.length ? '<span><i style="background:var(--fill-soft)"></i>Still inside it <b>'+(waiting.length-waitDue.length)+'</b></span>' : "")+'</span></button>' : "";
  const repSel = S.open && S.open.startsWith("rep:") ? (S.open==="rep:__wait" ? waiting : who.get(S.open.slice(4))) : null;
  const rowFor = (label, L) => { const A = L.filter(c=>c.route), W = A.filter(c=>c.touchMs), D = A.filter(c=>c.dueYet);
    return '<tr><th scope="row">'+label+'</th><td>'+L.length+'</td><td>'+A.length+'</td><td>'+A.filter(c=>c.tvl).length+'</td>'+
      '<td>'+W.length+' <small>'+pct(W.length, A.length)+'</small></td><td>'+(D.length ? A.filter(c=>c.fast).length+' <small>'+pct(A.filter(c=>c.fast).length, D.length)+'</small>' : "–")+'</td>'+
      '<td>'+fmtBiz(median(W.map(c=>c.biz)))+'</td><td>'+A.filter(c=>c.introOk).length+'</td><td>'+A.filter(c=>c.clientOk).length+'</td></tr>'; };
  const streamRows = Object.keys(STREAM).map(k=>{ const L = x.all.filter(c=>c.streams.has(k)); return L.length ? rowFor(h(STREAM[k]), L) : ""; }).join("") + rowFor("All", x.all);
  const stageRows = STAGES.map(s=>{ const L = x.all.filter(c=>(c.stage||"")===s.k || (s.k==="" && c.stage==="error")); if(!L.length) return "";
    const W = L.filter(c=>c.touchMs);
    return '<tr><th scope="row" title="'+h(s.tip)+'">'+h(s.label)+'<small>'+(s.route?"routable":"left out")+'</small></th><td>'+L.length+'</td><td>'+W.length+' <small>'+pct(W.length, L.length)+'</small></td>'+
      '<td>'+fmtBiz(median(W.map(c=>c.biz)))+'</td><td>'+(s.route ? L.filter(c=>c.introOk).length : "–")+'</td><td>'+(s.route ? L.filter(c=>c.clientOk).length : "–")+'</td></tr>'; }).join("");
  const repHtml = '<p class="wf-lede">How we know: every morning at 7:50 we look in HubSpot for the first call (any attempt), outgoing email or meeting logged on the company after the hit. The rep is whoever owns that call, email or meeting. CST has no assigned rep per lead, so each card is a rep\'s first touches. Click a card to see the companies.</p>'+
    (repKeys.length || waiting.length ? '<div class="wf-reps-grid">'+repKeys.map(repCard).join("")+waitCard+'</div>'+(repSel ? '<div class="wf-card wf-panel">'+listHtml(repSel)+'</div>' : "")
      : '<p class="wf-fhint">No routable companies in this period.</p>')+
    '<details class="wf-more"><summary>By stream: CST traffic vs JF cross-seeds</summary><div class="table-wrap"><table class="wf-tbl"><thead><tr><th>Stream</th><th>Companies</th><th>Routable</th><th>TVL handed</th><th>Worked</th><th>Within 1 business day</th><th>Median to first touch</th><th>Soft FTA</th><th>Client meeting</th></tr></thead><tbody>'+streamRows+'</tbody></table></div></details>'+
    '<details class="wf-more"><summary>By where the company stood in the CST pipeline on the hit day</summary><div class="table-wrap"><table class="wf-tbl"><thead><tr><th>CST pipeline on the hit day</th><th>Companies</th><th>Worked</th><th>Median to first touch</th><th>Soft FTA</th><th>Client meeting</th></tr></thead><tbody>'+(stageRows || '<tr><td colspan="6">None</td></tr>')+'</tbody></table></div></details>';
  const repLine = repKeys.slice(0, 3).map(k=>h(k.split(" ")[0])+" "+who.get(k).length).join(" · ");

  const foot = '<p class="wf-foot">Before the CST engine: every company the product team identified on '+(S.site==="all" ? "cloudsecuretech.com, plus the jumpfactor.net companies it scored not MSP (the JF → CST cross-seed candidates)," : S.site==="cst" ? "cloudsecuretech.com" : "jumpfactor.net that it scored not MSP (JF cross-seed candidates)")+' in the period. CST-site MSPs are sent to JF as cross-seeds and are counted in the JF RTB report. '+
    'Reached = the CST engine logged the company (CST Daily Unique RTB Hits) from the day before to 3 days after the hit. '+
    'Excluded = left out on purpose: by the routing bridge (already a product lead; JF-site visit that isn\'t a directory page; no contact email and not 20–500 employees, not US/Canada, or not on a CST buying page), '+
    'or by the CST engine itself (wrong country, JF client, scored MSP, permanently excluded, size/location, JF\'s business line, lookup timeout; recorded from Dec 3). '+
    'Inside the CST engine: companies the CST engine logged in the period (CST-site keepers and JF cross-seeds), one line per company, followed to today. '+
    'CST pipeline on the hit day = its CST Service pipeline deals created before the hit day, by their stage today; companies with a soft FTA, client meeting or won deal already are not routable. '+
    'Worked = the first call (any attempt), outgoing email or meeting logged on the company in HubSpot after the hit, by anyone, checked once a day at 7:50am (today\'s hits show as not worked until tomorrow morning). Business time: 9am to 6pm Toronto, Monday to Friday (1 day = 9 hours). '+
    'Soft FTA / client meeting = a CST Service pipeline deal booked on or after the hit day (soft FTA: intro deal, its CST booked date; client meeting: its client booked date), within 90 days. Bookings reach HubSpot after Ali\'s EOD is approved, so recent weeks fill in late. '+
    'Data from Oct 6.</p>';
  body.innerHTML =
    '<div class="wf-tiles">'+tiles.map(t=>'<div class="wf-tile"><div class="wf-tn '+(t.tone||"")+'">'+h(t.n)+'</div><div class="wf-tl">'+h(t.l)+'</div><div class="wf-ts">'+h(t.s)+'</div></div>').join("")+'</div>'+
    (notChecked.length > x.all.length/2 ? '<div class="wf-mark before"><b>Still filling in.</b> '+notChecked.length+' of '+x.all.length+' companies have not been looked up in HubSpot yet; the daily job works through the backlog (about 500 new companies a run).</div>' : '')+
    sec("flow", "From the website to the CST engine", y.reached.length+" of "+y.pros.length+" CST prospects reached the engine", flowHtml)+
    sec("engine", "Inside the CST engine: routed, verified, worked, booked", x.worked.length+" of "+x.act.length+" routable worked · "+x.booked.length+" booked", funHtml)+
    sec("handed", "Handed over to reps in this period", hd.L.length+" handed"+(hd.old.length ? " · "+hd.old.length+" from earlier visits" : "")+" · "+hd.worked.length+" worked since", hdHtml)+
    sec("excluded", "Excluded, and why", famTot ? famLine : "nothing excluded", exHtml)+
    sec("reps", "Who is working the leads", repLine ? "first touches: "+repLine+(waiting.length ? " · "+waiting.length+" not worked yet" : "") : (waiting.length ? waiting.length+" routable, none worked yet" : "no rep touches yet"), repHtml)+
    sec("how", "How this is counted", "", foot);
}
// 12-08: the company name opens its HubSpot record (same as the JF report); ↗ opens the website
const site = d => d && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d) ? '<a class="wf-site" href="https://'+h(d)+'" target="_blank" rel="noopener noreferrer"><b>'+h(d)+'</b></a>' : '<b>'+h(d||"")+'</b>';
const hsCo = dom => { const cid = S.data.cid.get(dom);
  return cid && /^\d+$/.test(cid) ? '<a class="wf-site" href="https://app.hubspot.com/contacts/1905790/record/0-2/'+cid+'" target="_blank" rel="noopener noreferrer" title="Open in HubSpot"><b>'+h(dom)+'</b></a> <a class="wf-web" href="https://'+h(dom)+'" target="_blank" rel="noopener noreferrer" title="Open the website">↗</a>' : site(dom); };
function listSrcHtml(list){
  if(!list || !list.length) return '<div class="wf-list"><p class="wf-none">None</p></div>';
  const L = list.slice().sort((a,b)=>a.first<b.first?1:a.first>b.first?-1:a.dom<b.dom?-1:1), CAP = 400;
  const yes = v => v ? "Yes" : "–";
  const whyTxt = c => c.why==="eng" ? "Excluded by the engine: "+h(ENG[c.eng.reason]||c.eng.reason)+(c.eng.detail ? ' <small>'+h(c.eng.detail)+'</small>' : '')
    : c.why ? (c.why==="unk" ? '<span class="warn">'+h(WK.unk.l)+'</span>' : "Excluded: "+h(WK[c.why].l)) : "–";
  return '<div class="wf-list"><table class="wf-tbl small"><thead><tr><th>Company</th><th>First hit</th><th>Site</th><th>Sources</th><th>Employees</th><th>MSP</th><th>Visited before</th><th>Already a lead</th><th>Contact email</th><th>Reached CST engine</th></tr></thead><tbody>'+
    L.slice(0, CAP).map(c=>'<tr><td>'+hsCo(c.dom)+'</td><td>'+lbl(c.first)+(c.days>1?' <small>+'+(c.days-1)+' days</small>':'')+'</td><td>'+[...c.sites].map(s=>s==="cst"?"CST":"JF").join(", ")+'</td>'+
      '<td>'+h([...c.srcs].map(s=>s.replace(/^SRC-/,"")).join(", ")||"–")+'</td><td>'+(c.emp ? c.emp.toLocaleString("en-US") : "–")+'</td><td>'+(c.msp?"Yes (→ JF"+(c.toJf?"":", not reached")+")":"–")+'</td><td>'+yes(c.seen)+'</td><td>'+(c.lead?"Yes":"–")+'</td><td>'+yes(c.emailP)+'</td>'+
      '<td>'+(c.msp?"–":c.reached?(c.viaXs?"Yes · JF cross-seed":"Yes"):whyTxt(c))+'</td></tr>').join("")+
    '</tbody></table>'+(L.length > CAP ? '<p class="wf-none">Showing the latest '+CAP+' of '+L.length.toLocaleString("en-US")+'.</p>' : '')+'</div>';
}
function listHtml(list){
  if(!list || !list.length) return '<div class="wf-list"><p class="wf-none">None</p></div>';
  const L = list.slice().sort((a,b)=>a.first<b.first?1:a.first>b.first?-1:a.dom<b.dom?-1:1), CAP = 400;
  return '<div class="wf-list"><table class="wf-tbl small"><thead><tr><th>Company</th><th>Hit</th><th>Stream</th><th>CST pipeline</th><th>TVL</th><th>First touch</th><th>Booked</th></tr></thead><tbody>'+
    L.slice(0, CAP).map(c=>{ const st = SK[c.stage||""] || SK[""];
      const t = c.touchMs ? h(c.ttype)+" by "+h(c.tby||"?")+" · "+fmtBiz(c.biz) : (c.route ? '<span class="warn">none yet ('+fmtBiz(c.bizOpen)+' open)</span>' : "–");
      const tv = c.tvl ? "verified "+lbl(c.tvl) : c.queued ? (c.leftAs ? "queued "+lbl(c.queued)+", left as "+h(c.leftAs) : "queued "+lbl(c.queued)) : "–";
      const bk = [c.introOk ? "soft FTA "+lbl(c.intro) : "", c.clientOk ? "client meeting "+lbl(c.client) : ""].filter(Boolean).join(", ") || "–";
      return '<tr><td>'+hsCo(c.dom)+(c.bl && c.bl!=="CST" ? ' <small>'+h(c.bl)+'</small>' : '')+'</td><td>'+lbl(c.first)+(c.hits>1?' <small>+'+(c.hits-1)+'</small>':'')+'</td>'+
        '<td>'+[...c.streams].map(s=>h(STREAM[s]||s)).join(", ")+(c.vc?' <small>visitor confirmed</small>':'')+'</td><td>'+(c.stop ? "Excluded by the engine: "+h(ENG[c.stop.reason]||c.stop.reason)+(c.stop.detail ? ' <small>'+h(c.stop.detail)+'</small>' : '') : h(st.label))+(c.noIcp ? ' <small>no contact (title not ICP)</small>' : '')+'</td><td>'+tv+'</td><td>'+t+'</td><td>'+bk+'</td></tr>'; }).join("")+
    '</tbody></table>'+(L.length > CAP ? '<p class="wf-none">Showing the latest '+CAP+' of '+L.length.toLocaleString("en-US")+'.</p>' : '')+'</div>';
}

/* ---------- load + events ---------- */
const etFmt = new Intl.DateTimeFormat("en-US", {timeZone:"America/Toronto", month:"short", day:"numeric", hour:"numeric", minute:"2-digit"});
async function load(){
  S.err = ""; render();
  try{
    const r = await fetch(API+"/cst?since=2026-10-01", {headers:{Authorization:"Bearer "+token()}, cache:"no-store"});
    const j = await r.json().catch(()=>({}));
    if(!r.ok || j.ok===false) throw new Error(j.error || "Request failed ("+r.status+")");
    const cid = new Map();
    const hits = (j.hits||[]).map(([d, dom, srcs, high, vc, email, at, stage, bl, touch, ttype, tby, intro, client, tvl, queued, leftAs, leftD, co])=>{
      if(co && !cid.has(dom)) cid.set(dom, String(co));
      return {d, dom, streams:new Set(String(srcs||"").split(",").filter(Boolean)), high, vc, email, at, stage, bl, touch, ttype, tby, intro, client, tvl:tvl || (leftAs==="Done" && leftD ? leftD : null), handed:tvl, queued, leftAs, leftD}; });
    const src = (j.src||[]).map(([d, site, dom, s, f, gate, emp])=>({d, site, dom, srcs:String(s||"").split(",").filter(Boolean), f:+f||0, gate:gate||"", emp:+emp||0}));
    const ex = new Map();
    (j.excl||[]).forEach(([d, dom, reason, detail, stream])=>{ (ex.get(dom) || ex.set(dom, []).get(dom)).push({d, reason, detail, stream}); });
    S.data = {hits, src, ex, cid};
    const lastHit = hits.length ? hits[hits.length-1].d : "";
    $("csFresh").textContent = "Loaded "+etFmt.format(new Date())+" ET. CST engine hits through "+(lastHit ? lbl(lastHit) : "–")+
      "; product hits copied hourly; HubSpot stage, first touch and bookings checked every morning at 7:50.";
  }catch(e){ S.err = e.message; }
  render();
}
$("csSite").addEventListener("click", e=>{ const b = e.target.closest("button[data-s]"); if(!b) return;
  S.site = b.dataset.s; S.open = null; S.fam = null; $("csSite").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed", String(x===b))); render(); });
$("csView").addEventListener("click", e=>{ const b = e.target.closest("button[data-v]"); if(!b) return;
  S.view = b.dataset.v; S.idx = 0; S.open = null; S.fam = null; $("csView").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed", String(x===b))); render(); });
$("csPrev").addEventListener("click", ()=>{ S.idx++; S.open = null; S.fam = null; render(); });
$("csNext").addEventListener("click", ()=>{ S.idx--; S.open = null; S.fam = null; render(); });
$("csBody").addEventListener("click", e=>{
  const f = e.target.closest("[data-fam]");
  if(f){ S.fam = S.fam===f.dataset.fam ? null : f.dataset.fam; S.open = null; render(); return; }
  const b = e.target.closest("button[data-step]"); if(!b) return;
  S.open = S.open===b.dataset.step ? null : b.dataset.step; render(); });
$("csBody").addEventListener("toggle", e=>{ const d = e.target; if(d.matches && d.matches("details.wf-sec")) S.secOpen[d.dataset.sec] = d.open; }, true);
// load on first open of the tab (the payload is ~1 MB): a click, a #cst link or the remembered tab
let started = false;
const go = () => { if(!started && !$("cstSec").hidden){ started = true; load(); } };
new MutationObserver(go).observe($("cstSec"), {attributes:true, attributeFilter:["hidden"]});
go();
})();
