/* ---------- RevOps L10: CST RTB waterfall (2026-12-03) ----------
   Vianney 12-03: "build the same thing for CST so we have oversight from there, straight CST traffic and JF cross-seeds".
   Same idea as the JF RTB report (revops-rtb.js), for the CST engine (n8n YEHLHbBzOxln0sYw, Ali):
   companies the product team identified that are CST's to work -> reached the CST engine -> where they stood in the CST
   Service pipeline -> contacts verified (TVL) -> worked by a rep -> within 1 business day -> soft FTA / client meeting booked.
   Data: lb-auto GET /cst = Supabase cst_l10_payload() (refreshed daily: n8n gZFVkzX152rvAGc6 at 7:50, product hits at 7:30).
     hits [day, domain, streams, high intent, visitor confirmed, person email, first time, stage, business line, touch at,
           touch type, touched by, soft FTA booked day, client meeting booked day, first TVL-added day, queued day, left queue as, left day]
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
const S = { data:null, view:"week", site:"all", idx:1, open:null, err:"" };

/* ---------- dates + business time (Toronto, 9-6 weekdays) ---------- */
const d2s = d => d.getUTCFullYear()+"-"+String(d.getUTCMonth()+1).padStart(2,"0")+"-"+String(d.getUTCDate()).padStart(2,"0");
const s2d = s => new Date(Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10)));
const add = (s,n) => { const d = s2d(s); d.setUTCDate(d.getUTCDate()+n); return d2s(d); };
const lbl = s => s ? MON[+s.slice(5,7)-1]+" "+(+s.slice(8,10)) : "";
const torNow = () => new Date().toLocaleDateString("en-CA", {timeZone:"America/Toronto"});
const days = (a,b) => Math.round((s2d(b)-s2d(a))/864e5);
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
    ["intro","client","tvl","queued"].forEach(k=>{ if(x[k] && (!c[k] || x[k] < c[k])) c[k] = x[k]; });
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

/* ---------- render ---------- */
function render(){
  const body = $("csBody");
  if(S.err){ body.innerHTML = '<div class="wf-empty"><b>Could not load the CST numbers.</b>'+h(S.err)+'</div>'; return; }
  if(!S.data){ body.innerHTML = '<div class="wf-empty"><b>Loading the CST waterfall…</b></div>'; return; }
  const P = periods(); S.idx = Math.min(Math.max(S.idx,0), P.length-1);
  const p = P[S.idx]; $("csPeriod").textContent = p.label;
  $("csPrev").disabled = S.idx >= P.length-1; $("csNext").disabled = S.idx <= 0;
  const x = cohort(p), y = srcCohort(p);
  const med = median(x.worked.map(c=>c.biz));
  const P1 = Math.max(1, y.all.length), P2 = Math.max(1, x.all.length);
  const lost = y.out.length, unk = y.byWhy.unk.length;
  const engWhy = L => { const n = {}; L.forEach(c=>{ const k = (c.eng||c.stop||{}).reason; if(k) n[k] = (n[k]||0)+1; });
    return Object.keys(n).sort((a,b)=>n[b]-n[a]).map(k=>(ENG[k]||k)+": "+n[k]).join(" · "); };
  const prodDoms = new Set(y.pros.map(c=>c.dom)), engNotSeen = x.all.filter(c=>!prodDoms.has(c.dom)).length;
  const byStream = k => x.all.filter(c=>c.streams.has(k)).length;
  const streamLine = Object.keys(STREAM).map(k=>byStream(k) ? STREAM[k]+" "+byStream(k) : "").filter(Boolean).join(" · ");
  const notChecked = x.all.filter(c=>!c.stage && !c.stop).length;
  const fastBase = x.due.length;
  const tiles = [
    {n:y.pros.length.toLocaleString("en-US"), l:"CST prospects identified", s:"companies the product team scored not MSP"+(S.site!=="jf" && y.msp.length ? " · "+y.msp.length+" CST-site MSPs go to JF" : "")},
    {n:pct(y.reached.length, y.pros.length), l:"Reached the CST engine", s:y.reached.length+" of "+y.pros.length, tone:y.pros.length ? (y.reached.length/y.pros.length >= .9 ? "ahead" : "behind") : ""},
    {n:pct(x.worked.length, x.act.length), l:"Worked by a rep", s:x.worked.length+" of "+x.act.length+" routable", tone:x.act.length ? (x.worked.length/x.act.length >= .8 ? "ahead" : "behind") : ""},
    {n:pct(x.fast.length, fastBase), l:"Worked within 1 business day", s:fastBase ? x.fast.length+" of "+fastBase+" past their first business day" : "none due yet", tone:fastBase ? (x.fast.length/fastBase >= .8 ? "ahead" : "behind") : ""},
    {n:med==null ? "–" : fmtBiz(med), l:"Median time to first touch", s:"business time, 9 to 6 ET, weekdays"},
    {n:pct(x.booked.length, x.act.length), l:"Hit → meeting booked", s:x.intro.length+" soft FTAs, "+x.client.length+" client meetings (within 90 days)"},
  ];
  const steps = [
    {div:"Before the CST engine · identified by the product team"},
    {k:"id", l:"Companies identified", n:y.all.length, list:y.all, src:true, max:P1,
      sub:(S.site!=="jf" ? "CST site "+y.all.filter(c=>c.sites.has("cst")).length.toLocaleString("en-US") : "")+(S.site==="all" ? " + " : "")+(S.site!=="cst" ? "JF site (not MSP) "+y.all.filter(c=>!c.sites.has("cst")).length.toLocaleString("en-US") : "")+
        " · JF-site MSPs are JF's and are left out"},
    {k:"seen", l:"Visited on an earlier day", n:y.seen.length, of:y.all.length, list:y.seen, src:true, max:P1, cls:"sub info", sub:"Their first visit this "+UNIT()+" wasn't their first ever"},
    S.site!=="jf" ? {k:"msp", l:"CST-site MSPs, sent to JF as cross-seeds", n:y.msp.length, of:y.all.length, list:y.msp, src:true, max:P1, cls:"sub info",
      sub:y.mspToJf.length+" of them reached the JF engine (see the JF RTB report, CST cross-seeds). Not CST prospects."} : null,
    {k:"pros", l:"CST prospects (scored not MSP)", n:y.pros.length, of:y.all.length, list:y.pros, src:true, max:P1},
    {k:"reached", l:"Reached the CST engine", n:y.reached.length, of:y.pros.length, list:y.reached, src:true, max:P1,
      sub:lost ? (lost-unk)+" excluded on purpose (reasons below)"+(unk ? " · "+unk+" with no reason recorded" : "") : "Every prospect reached it", warn:unk},
    lost ? {k:"out", l:"Excluded before the CST engine", n:lost, of:y.pros.length, list:y.out, src:true, max:P1, cls:"sub info",
      sub:"Each company counted once, under the first reason that applies"} : null,
    ...WHY.map(w=>{ const L = y.byWhy[w.k]; if(!L.length) return null;
      return {k:"why_"+w.k, l:w.l, n:L.length, of:y.pros.length, list:L, src:true, max:P1, cls:"sub"+(w.k==="unk"?" leak":""), tip:w.tip,
        sub:w.k==="eng" ? engWhy(L) : w.tip, warn:w.k==="unk" ? L.length : 0}; }),
    {div:"Inside the CST engine"},
    {k:"recv", l:"Companies logged by the CST engine", n:x.all.length, list:x.all, max:P2,
      sub:(streamLine ? streamLine+" · " : "")+x.all.filter(c=>c.email).length+" with a person email, "+x.all.filter(c=>c.vc).length+" visitor confirmed, "+x.all.filter(c=>c.high).length+" high intent"+
        (engNotSeen ? " · "+engNotSeen+" not in the product list above this "+UNIT() : "")},
    x.stopped.length ? {k:"stopped", l:"Excluded by the CST engine after logging", n:x.stopped.length, of:x.all.length, list:x.stopped, max:P2, cls:"sub info",
      sub:engWhy(x.stopped)} : null,
    {k:"act", l:"Routable to a rep", n:x.act.length, of:x.all.length, list:x.act, max:P2,
      sub:(x.notRoute.length-notChecked)+" already had a soft FTA, client meeting or won deal"+(x.stopped.length ? " · "+x.stopped.length+" excluded by the engine" : "")+
        (notChecked ? " · "+notChecked+" not checked yet (the 7:50 job catches up)" : "")+(x.noIcp.length ? " · "+x.noIcp.length+" routed without a contact (title not ICP)" : "")},
    {k:"tvl", l:"Contacts verified (TVL) and handed over", n:x.tvl.length, of:x.act.length, list:x.tvl, max:P2,
      sub:x.queued.length ? x.queued.length+" queued for TVL, not verified yet" : "TVL digest (cst-tvl-digest) after the hit", warn:0},
    {k:"worked", l:"Worked (call, email or meeting after the hit)", n:x.worked.length, of:x.act.length, list:x.worked, max:P2, sub:(x.act.length-x.worked.length)+" with no touch yet", warn:x.act.length-x.worked.length},
    {k:"fast", l:"Worked within 1 business day", n:x.fast.length, of:fastBase, list:x.fast, max:P2, sub:"of the "+fastBase+" whose first business day has passed"},
    {k:"booked", l:"Meeting booked after the hit (within 90 days)", n:x.booked.length, of:x.act.length, list:x.booked, max:P2, sub:"soft FTA or client meeting"},
    {k:"intro", l:"Soft FTA booked", n:x.intro.length, of:x.act.length, list:x.intro, max:P2, cls:"sub"},
    {k:"client", l:"Client meeting booked", n:x.client.length, of:x.act.length, list:x.client, max:P2, cls:"sub"},
  ].filter(Boolean);
  const stepRow = s => {
    if(s.div) return '<li class="wf-div">'+h(s.div)+'</li>';
    const w = Math.max(2, Math.round(100*(s.n||0)/Math.max(1, s.max||1)));
    return '<li class="wf-step'+(s.cls?" "+s.cls:"")+'"'+(s.tip?' title="'+h(s.tip)+'"':'')+'>'+
      '<button type="button" class="wf-stepbtn" data-step="'+s.k+'" aria-expanded="'+(S.open===s.k)+'">'+
      '<span class="wf-l">'+h(s.l)+(s.sub?'<small class="'+(s.warn?"warn":"")+'">'+h(s.sub)+'</small>':'')+'</span>'+
      '<span class="wf-bar"><span style="width:'+w+'%"></span></span>'+
      '<span class="wf-n">'+Number(s.n||0).toLocaleString("en-US")+(s.of!=null?'<small>'+pct(s.n, s.of)+'</small>':'')+'</span></button>'+
      (S.open===s.k ? (s.src ? listSrcHtml(s.list) : listHtml(s.list)) : "")+'</li>';
  };
  // by stream: where each feed lands
  const rowFor = (label, L) => { const A = L.filter(c=>c.route), W = A.filter(c=>c.touchMs), D = A.filter(c=>c.dueYet);
    return '<tr><th scope="row">'+label+'</th><td>'+L.length+'</td><td>'+A.length+'</td><td>'+A.filter(c=>c.tvl).length+'</td>'+
      '<td>'+W.length+' <small>'+pct(W.length, A.length)+'</small></td><td>'+(D.length ? A.filter(c=>c.fast).length+' <small>'+pct(A.filter(c=>c.fast).length, D.length)+'</small>' : "–")+'</td>'+
      '<td>'+fmtBiz(median(W.map(c=>c.biz)))+'</td><td>'+A.filter(c=>c.introOk).length+'</td><td>'+A.filter(c=>c.clientOk).length+'</td></tr>'; };
  const streamRows = Object.keys(STREAM).map(k=>{ const L = x.all.filter(c=>c.streams.has(k)); return L.length ? rowFor(h(STREAM[k]), L) : ""; }).join("") + rowFor("All", x.all);
  const stageRows = STAGES.map(s=>{ const L = x.all.filter(c=>(c.stage||"")===s.k || (s.k==="" && c.stage==="error")); if(!L.length) return "";
    const W = L.filter(c=>c.touchMs);
    return '<tr><th scope="row" title="'+h(s.tip)+'">'+h(s.label)+'<small>'+(s.route?"routable":"left out")+'</small></th><td>'+L.length+'</td><td>'+W.length+' <small>'+pct(W.length, L.length)+'</small></td>'+
      '<td>'+fmtBiz(median(W.map(c=>c.biz)))+'</td><td>'+(s.route ? L.filter(c=>c.introOk).length : "–")+'</td><td>'+(s.route ? L.filter(c=>c.clientOk).length : "–")+'</td></tr>'; }).join("");
  const who = {}; x.worked.forEach(c=>{ const k = c.tby || "Unknown owner"; (who[k] = who[k] || []).push(c); });
  const whoRows = Object.keys(who).sort((a,b)=>who[b].length-who[a].length).map(k=>{ const L = who[k];
    return '<tr><th scope="row">'+h(k)+'</th><td>'+L.length+'</td><td>'+L.filter(c=>c.fast).length+'</td><td>'+fmtBiz(median(L.map(c=>c.biz)))+'</td><td>'+
      ["call","email","meeting"].map(t=>{ const n = L.filter(c=>c.ttype===t).length; return n ? n+" "+t+(n>1?"s":"") : ""; }).filter(Boolean).join(", ")+'</td></tr>'; }).join("");
  body.innerHTML =
    '<div class="wf-tiles">'+tiles.map(t=>'<div class="wf-tile"><div class="wf-tn '+(t.tone||"")+'">'+h(t.n)+'</div><div class="wf-tl">'+h(t.l)+'</div><div class="wf-ts">'+h(t.s)+'</div></div>').join("")+'</div>'+
    (notChecked > x.all.length/2 ? '<div class="wf-mark before"><b>Still filling in.</b> '+notChecked+' of '+x.all.length+' companies have not been looked up in HubSpot yet; the daily job works through the backlog (about 500 new companies a run).</div>' : '')+
    '<div class="wf-card"><ol class="wf-steps">'+steps.map(stepRow).join("")+'</ol></div>'+
    '<h3 class="wf-h3">By stream: CST traffic vs JF cross-seeds</h3>'+
    '<div class="table-wrap"><table class="wf-tbl"><thead><tr><th>Stream</th><th>Companies</th><th>Routable</th><th>TVL handed</th><th>Worked</th><th>Within 1 business day</th><th>Median to first touch</th><th>Soft FTA</th><th>Client meeting</th></tr></thead><tbody>'+streamRows+'</tbody></table></div>'+
    '<h3 class="wf-h3">Where they stood in the CST pipeline on the hit day</h3>'+
    '<div class="table-wrap"><table class="wf-tbl"><thead><tr><th>CST pipeline on the hit day</th><th>Companies</th><th>Worked</th><th>Median to first touch</th><th>Soft FTA</th><th>Client meeting</th></tr></thead><tbody>'+(stageRows || '<tr><td colspan="6">None</td></tr>')+'</tbody></table></div>'+
    (whoRows ? '<h3 class="wf-h3">Who made the first touch</h3><div class="table-wrap"><table class="wf-tbl"><thead><tr><th>Rep</th><th>First touches</th><th>Within 1 business day</th><th>Median time</th><th>How</th></tr></thead><tbody>'+whoRows+'</tbody></table></div>' : '')+
    '<p class="wf-foot">Before the CST engine: every company the product team identified on '+(S.site==="all" ? "cloudsecuretech.com, plus the jumpfactor.net companies it scored not MSP (the JF → CST cross-seed candidates)," : S.site==="cst" ? "cloudsecuretech.com" : "jumpfactor.net that it scored not MSP (JF cross-seed candidates)")+' in the period. CST-site MSPs are sent to JF as cross-seeds and are counted in the JF RTB report. '+
    'Reached = the CST engine logged the company (CST Daily Unique RTB Hits) from the day before to 3 days after the hit. '+
    'Excluded = left out on purpose: by the routing bridge (already a product lead; JF-site visit that isn\'t a directory page; no contact email and not 20–500 employees, not US/Canada, or not on a CST buying page), '+
    'or by the CST engine itself (wrong country, JF client, scored MSP, permanently excluded, size/location, JF\'s business line, lookup timeout; recorded from Dec 3). '+
    'Inside the CST engine: companies the CST engine logged in the period (CST-site keepers and JF cross-seeds), one line per company, followed to today. '+
    'CST pipeline on the hit day = its CST Service pipeline deals created before the hit day, by their stage today. '+
    'Worked = the first call (any attempt), outgoing email or meeting logged on the company in HubSpot after the hit, by anyone. Business time: 9am to 6pm Toronto, Monday to Friday (1 day = 9 hours). '+
    'Soft FTA / client meeting = a CST Service pipeline deal booked on or after the hit day (soft FTA: intro deal, its CST booked date; client meeting: its client booked date), within 90 days. Bookings reach HubSpot after Ali\'s EOD is approved, so recent weeks fill in late. '+
    'Data from Oct 6, refreshed daily at 7:50am.</p>';
}
function listSrcHtml(list){
  if(!list || !list.length) return '<div class="wf-list"><p class="wf-none">None</p></div>';
  const L = list.slice().sort((a,b)=>a.first<b.first?1:a.first>b.first?-1:a.dom<b.dom?-1:1), CAP = 400;
  const yes = v => v ? "Yes" : "–";
  const whyTxt = c => c.why==="eng" ? "Excluded by the engine: "+h(ENG[c.eng.reason]||c.eng.reason)+(c.eng.detail ? ' <small>'+h(c.eng.detail)+'</small>' : '')
    : c.why ? (c.why==="unk" ? '<span class="warn">'+h(WK.unk.l)+'</span>' : "Excluded: "+h(WK[c.why].l)) : "–";
  return '<div class="wf-list"><table class="wf-tbl small"><thead><tr><th>Company</th><th>First hit</th><th>Site</th><th>Sources</th><th>Employees</th><th>MSP</th><th>Visited before</th><th>Already a lead</th><th>Contact email</th><th>Reached CST engine</th></tr></thead><tbody>'+
    L.slice(0, CAP).map(c=>'<tr><td><b>'+h(c.dom)+'</b></td><td>'+lbl(c.first)+(c.days>1?' <small>+'+(c.days-1)+' days</small>':'')+'</td><td>'+[...c.sites].map(s=>s==="cst"?"CST":"JF").join(", ")+'</td>'+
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
      return '<tr><td><b>'+h(c.dom)+'</b>'+(c.bl && c.bl!=="CST" ? ' <small>'+h(c.bl)+'</small>' : '')+'</td><td>'+lbl(c.first)+(c.hits>1?' <small>+'+(c.hits-1)+'</small>':'')+'</td>'+
        '<td>'+[...c.streams].map(s=>h(STREAM[s]||s)).join(", ")+(c.vc?' <small>visitor confirmed</small>':'')+'</td><td>'+(c.stop ? "Excluded by the engine: "+h(ENG[c.stop.reason]||c.stop.reason)+(c.stop.detail ? ' <small>'+h(c.stop.detail)+'</small>' : '') : h(st.label))+(c.noIcp ? ' <small>no contact (title not ICP)</small>' : '')+'</td><td>'+tv+'</td><td>'+t+'</td><td>'+bk+'</td></tr>'; }).join("")+
    '</tbody></table>'+(L.length > CAP ? '<p class="wf-none">Showing the latest '+CAP+' of '+L.length.toLocaleString("en-US")+'.</p>' : '')+'</div>';
}

/* ---------- load + events ---------- */
async function load(){
  S.err = ""; render();
  try{
    const r = await fetch(API+"/cst?since=2026-10-01", {headers:{Authorization:"Bearer "+token()}, cache:"no-store"});
    const j = await r.json().catch(()=>({}));
    if(!r.ok || j.ok===false) throw new Error(j.error || "Request failed ("+r.status+")");
    const hits = (j.hits||[]).map(([d, dom, srcs, high, vc, email, at, stage, bl, touch, ttype, tby, intro, client, tvl, queued, leftAs, leftD])=>
      ({d, dom, streams:new Set(String(srcs||"").split(",").filter(Boolean)), high, vc, email, at, stage, bl, touch, ttype, tby, intro, client, tvl, queued, leftAs, leftD}));
    const src = (j.src||[]).map(([d, site, dom, s, f, gate, emp])=>({d, site, dom, srcs:String(s||"").split(",").filter(Boolean), f:+f||0, gate:gate||"", emp:+emp||0}));
    const ex = new Map();
    (j.excl||[]).forEach(([d, dom, reason, detail, stream])=>{ (ex.get(dom) || ex.set(dom, []).get(dom)).push({d, reason, detail, stream}); });
    S.data = {hits, src, ex};
  }catch(e){ S.err = e.message; }
  render();
}
$("csSite").addEventListener("click", e=>{ const b = e.target.closest("button[data-s]"); if(!b) return;
  S.site = b.dataset.s; S.open = null; $("csSite").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed", String(x===b))); render(); });
$("csView").addEventListener("click", e=>{ const b = e.target.closest("button[data-v]"); if(!b) return;
  S.view = b.dataset.v; S.idx = b.dataset.v==="week" ? 1 : 0; S.open = null; $("csView").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed", String(x===b))); render(); });
$("csPrev").addEventListener("click", ()=>{ S.idx++; S.open = null; render(); });
$("csNext").addEventListener("click", ()=>{ S.idx--; S.open = null; render(); });
$("csBody").addEventListener("click", e=>{ const b = e.target.closest("button[data-step]"); if(!b) return;
  S.open = S.open===b.dataset.step ? null : b.dataset.step; render(); });
// load on first open of the tab (the payload is ~1 MB): a click, a #cst link or the remembered tab
let started = false;
const go = () => { if(!started && !$("cstSec").hidden){ started = true; load(); } };
new MutationObserver(go).observe($("cstSec"), {attributes:true, attributeFilter:["hidden"]});
go();
})();
