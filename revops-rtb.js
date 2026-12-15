/* ---------- RevOps L10: RTB waterfall (2026-11-24) ----------
   One cohort per period: the companies hit in that period, followed to today.
   Website visitors -> companies identified -> MSPs -> where each MSP stood in HubSpot on the hit day ->
   handed to a rep (owned deals: the rep is DMed at the hit; everything else: when TVL hands it to a BDR) ->
   worked (first call, outgoing email or meeting on the company after the hit) -> worked within 1 business day -> booked a call.
   Data: lb-auto GET /rtb = Supabase rtb_l10_payload() (same feed as the Sales L10 rows, n8n MG3H1WGmKz9AsL0X daily 7:45, and hourly 8am-8pm ET via the refresh chain aSaYa7GOzZvUmCO6 since 12-04).
     hits  [date, domain, seg, cst, class, stage, routed, first hit time, first touch time, touch type, touched by, check reason, second-opinion reason, assigned BDR HubSpot id (12-08, rtb_hit_stage.bdr_id, set by Step 2 since Dec 1), HubSpot company id (12-08, rtb_hit_stage.company_id: the name links to the record)]
           check reason (12-07): non = vendor|public|enterprise|notit|scrub|cache, msp = second (decided by the second-opinion check), unclear = held|error|unclear
     down  [date, domain, t|c]     books [booking day, company domain]
     src   [date, site jf|cst, domain, sources, flags]  (11-24) every company the product team identified, before our engine
           (n8n hGVLl6MHWvYTqBd6 copies the product MariaDB daily 7:30). flags: 1 product scored MSP, 2 person email,
           4 seen on an earlier day, 8 already in the product leads table (the bridge never forwards it),
           16 our engine received it (JF stream), 32 received as a CST cross-seed
     src[5] (12-04) page group of the company's first page that day (Supabase rtb_page_groups / rtb_page_group())
     pg    [id, order, name, regex, relevant, note]  (12-04) landing-page groups, one rule list for SQL and this page
     ga_pg [grain, start, grp, page group, sessions, users]  (12-04) GA visitors per page group per stored week / month
           (n8n MG3H1 "Save GA pages" -> rtb_ga_page); other ranges use /rtb-ga's pages list, grouped here with the same rules
     resend [logged day, domain, original hit day, site, window from, window to, batch]  (12-03) hits re-sent to our engine
           later (table rtb_resend: 148 Nov MSPs lost to the pre-Nov-24 bridge bugs, re-sent Dec 3). The report moves each
           re-sent hit back to its original day, tags it "re-sent Dec 3" and starts its rep clock at the re-send.
     flags [domain, bits]  (11-24) the company's CURRENT HubSpot RTB flags (n8n XHIQ3neRVrWQ0Ttq daily 7:40, table rtb_company_flag):
           1 found, 2 flagged not MSP, 4 permanently excluded, 8 RTB active, 16 business line JF, 32 RTB TVL Due = To Do,
           64 intent standard/high. Used so "waiting for TVL" follows the JF RTB Fishing Queue (list 20129) rules. */
(function(){
"use strict";
const API = ((window.JF_CONFIG||{}).API_BASE||"").replace(/\/jf-sso$/, "/lb-auto");
const FROM = "2026-08-17", BOOK_DAYS = 90;
const $ = id => document.getElementById(id);
const h = s => String(s??"").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const token = () => { try{ return localStorage.getItem("jf_token"); }catch(e){ return null; } };
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

/* how each HubSpot bucket is handed to a rep (same rule as the RTB engine v3, Step 2 R3aV88O9ze7MLnGQ) */
const BUCKETS = [
  {k:"missed_deal",   label:"Missed meeting deal",       how:"dm",  tip:"Open deal in Reschedule Needed or Proposal No-Show. The BDR is DMed at the hit to rebook."},
  {k:"stale_deal",    label:"Stalled deal",              how:"dm",  tip:"Open AE-stage deal past the live window: no stage change and no prospect reply, held meeting or connected call with the AE in 60 days (45-day stage rule before Dec 15). DMed at the hit."},
  {k:"reengage_deal", label:"Re-engage deal",            how:"dm",  tip:"Open deal tagged Historical / Re-engage. Its BDR is DMed at the hit."},
  {k:"live_deal",     label:"Live deal (AE)",            how:"dm",  tip:"Open deal inside the live window. The AE is DMed at the hit. Left out of hit → booked."},
  {k:"net_new",       label:"Net new",                   how:"tvl", tip:"Not in HubSpot. Waits for TVL (contacts verified), then a BDR gets it in the digest."},
  {k:"crm_no_deal",   label:"In HubSpot, no deal",       how:"tvl", tip:"In HubSpot with no sales deal. Waits for TVL."},
  {k:"lost_deal",     label:"Lost deal (reactivation)",  how:"tvl", tip:"Last deal closed lost. Waits for TVL."},
  {k:"old_lost",      label:"Lost deal 6+ months ago",   how:"tvl", tip:"Last deal closed lost more than 6 months before the hit. Handled as a new RTB lead: TVL, then the 7-day list."},
  {k:"long_term",     label:"Long Term Pipeline",        how:"tvl", tip:"Open deal parked in Long Term Pipeline. Waits for TVL."},
  {k:"client",        label:"Client",                    how:"out", tip:"Closed-won before the hit. Not routed."},
  {k:"dq_deal",       label:"DQ'd deal",                 how:"out", tip:"DQ'd before the hit. Not routed."},
  {k:"cst_deal",      label:"Open CST deal",             how:"out", tip:"Has an open CST deal: CST's to work. Not routed here."},
  {k:"",              label:"Stage not checked yet",     how:"out", tip:"The hourly update hasn't looked it up yet."},
];
const BK = Object.fromEntries(BUCKETS.map(b=>[b.k, b]));
const NO_BOOK = new Set(["live_deal","client","dq_deal",""]);

const S = { data:null, view:"week", site:"all", idx:0, open:null, err:"", gaR:{}, custom:null, secOpen:{}, fam:null };
const F = { MSP:1, EMAIL:2, SEEN:4, LEAD:8, JF:16, CS:32, NA:64, OTH:128 };   // NA / OTH: visitor in US+Canada / elsewhere (11-27)
const HF = { FOUND:1, NONMSP:2, EXCL:4, ACTIVE:8, JFLINE:16, TODO:32, INTENT:64 };
/* where a TVL-bucket MSP with no TVL since the hit stands today (current HubSpot flags) */
const TVL_STATE = {
  queue: "in the fishing queue",
  notq:  "not queued: the engine found a deal or a booked call",
  noco:  "no HubSpot company with this domain",
  prior: "verified before the hit, not re-queued",
  stamp: "queued for TVL but never marked RTB active, so not in the fishing queue (Step 2 bug, Dec 1 to 3)",
  unk:   "HubSpot flags not read yet",
};
const SRC_LABEL = { "SRC-B":"Source B · company only (no contact)", "SRC-C":"Source C · visitor ID", "SRC-F":"Source F", "SRC-X":"Source X", "SRC-A":"Source A" };
const srcName = k => SRC_LABEL[k] || (k ? "Source "+k.replace(/^SRC-/,"") : "No source");

/* ---------- dates (Toronto) ---------- */
const d2s = d => d.getUTCFullYear()+"-"+String(d.getUTCMonth()+1).padStart(2,"0")+"-"+String(d.getUTCDate()).padStart(2,"0");
const s2d = s => new Date(Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10)));
const add = (s,n) => { const d = s2d(s); d.setUTCDate(d.getUTCDate()+n); return d2s(d); };
const lbl = s => MON[+s.slice(5,7)-1]+" "+(+s.slice(8,10));
// 12-03: "Dec 3" (or "Dec 3, Dec 9") for the re-send days of a list of companies
const resentOn = (L, k) => [...new Set(L.map(c=>c[k||"resent"]).filter(Boolean))].sort().map(lbl).join(", ");
const torNow = () => new Date().toLocaleDateString("en-CA", {timeZone:"America/Toronto"});
const days = (a,b) => Math.round((s2d(b)-s2d(a))/864e5);
// wall-clock parts in Toronto for an instant
const TZF = new Intl.DateTimeFormat("en-US", {timeZone:"America/Toronto", hour12:false, year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", weekday:"short"});
function tor(ms){ const o = {}; TZF.formatToParts(new Date(ms)).forEach(p=>o[p.type]=p.value);
  return {day:o.year+"-"+o.month+"-"+o.day, mins:(+o.hour%24)*60 + +o.minute, wd:o.weekday}; }
const OPEN = 9*60, CLOSE = 18*60;   // business hours: 9am-6pm Toronto, Mon-Fri
const isBiz = wd => wd!=="Sat" && wd!=="Sun";
/* business minutes between two instants (9-6 ET, weekdays). A weekend or evening hit starts the clock at the next opening. */
function bizMins(a, b){
  if(!(b > a)) return 0;
  const A = tor(a), B = tor(b); let total = 0;
  for(let d = A.day; d <= B.day; d = add(d,1)){
    const wd = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][s2d(d).getUTCDay()]; if(!isBiz(wd)) continue;
    const s = Math.max(OPEN, d===A.day ? A.mins : 0), e = Math.min(CLOSE, d===B.day ? B.mins : 24*60);
    if(e > s) total += e - s;
    if(d > A.day && days(A.day, d) > 120) break;
  }
  return total;
}
const fmtBiz = m => m==null ? "–" : m < 60 ? Math.round(m)+" min" : m < 9*60 ? (Math.round(m/6)/10)+" h" : (Math.round(m/54)/10)+" days";   // business time

/* ---------- periods ---------- */
// 11-27: Quarter, Year to date and Custom views. Data starts Aug 17 (FROM); earlier dates are clamped and labelled.
const UNIT = () => ({week:"week", month:"month", quarter:"quarter", ytd:"year", custom:"range"})[S.view] || "period";
const fmtD = s => MON[+s.slice(5,7)-1]+" "+(+s.slice(8,10));
function periods(){
  const today = torNow(), out = [];
  if(S.view==="quarter"){
    let y = +today.slice(0,4), q = Math.floor((+today.slice(5,7)-1)/3);
    while(true){ const start = y+"-"+String(q*3+1).padStart(2,"0")+"-01"; const end = d2s(new Date(Date.UTC(y, q*3+3, 0)));
      if(end < FROM) break;
      out.push({start:start<FROM?FROM:start, end, label:"Q"+(q+1)+" "+y+(end>=today?" (so far)":"")+(start<FROM?" (from Aug 17)":"")});
      q--; if(q<0){ q = 3; y--; } }
    return out;
  }
  if(S.view==="ytd"){
    const start = today.slice(0,4)+"-01-01";
    out.push({start:start<FROM?FROM:start, end:today, label:today.slice(0,4)+" to date"+(start<FROM?" (from Aug 17)":"")});
    return out;
  }
  if(S.view==="custom"){
    const c = S.custom || {}, from = c.from && c.from > FROM ? c.from : FROM, to = c.to && c.to < today ? c.to : today;
    out.push({start:from, end:to<from?from:to, label:fmtD(from)+" to "+fmtD(to<from?from:to)+", "+to.slice(0,4)+(c.from && c.from < FROM ? " (from Aug 17)" : "")});
    return out;
  }
  if(S.view==="week"){
    let mon = add(today, -((s2d(today).getUTCDay()+6)%7));
    while(mon >= add(FROM,-6)){ const end = add(mon,6); out.push({start:mon<FROM?FROM:mon, end, label:"Week of "+lbl(mon)+(end>=today?" (so far)":"")}); mon = add(mon,-7); }
  } else {
    let y = +today.slice(0,4), m = +today.slice(5,7);
    while(true){ const start = y+"-"+String(m).padStart(2,"0")+"-01"; if(start < "2026-08-01") break;
      const end = d2s(new Date(Date.UTC(y, m, 0)));
      out.push({start:start<FROM?FROM:start, end, label:MON[m-1]+" "+y+(end>=today?" (so far)":"")+(start<FROM?" (from Aug 17)":"")});
      m--; if(!m){ m = 12; y--; } }
  }
  return out;
}

/* 12-07: the MSP check clean-up note (CEO-facing, plain words). Shown on every period that ends on or after Nov 1. */
const DEC7_FROM = "2026-11-01";
const DEC7_NOTE = "Our MSP check had two problems. It let through companies we can’t sell to (software vendors that sell to MSPs, universities, a law firm), and it stopped real MSPs whenever it couldn’t read their website. On Dec 7 we fixed both and re-checked every hit back to Nov 1. 21 vendors and 2 universities came out. The 66 companies the check had stopped got an automatic second look at their website or a web search: 29 are MSPs, 31 are not, and 6 could not be told (placeholder or empty sites). No person reviews anything now; new hits get the same automatic second look. Click any step below to see the companies included and the reason for each one left out.";

/* ---------- the cohort for one period ---------- */
function cohort(p){
  const D = S.data, by = new Map();
  D.hits.forEach(x=>{
    if(x.d < p.start || x.d > p.end) return;
    const c = by.get(x.dom);
    if(!c){ by.set(x.dom, {...x, first:x.d, segs:new Set([x.seg])}); return; }
    c.seg = Math.max(c.seg, x.seg); c.segs.add(x.seg); c.cst = c.cst && x.cst;
    if(x.resent && !c.resent) c.resent = x.resent;
    if(x.cls==="msp" || (!c.cls && x.cls)){ c.cls = x.cls; c.ck = x.ck; c.sr = x.sr; }
    if(!c.stage && x.stage) c.stage = x.stage;
    if(!c.touch && x.touch){ c.touch = x.touch; c.ttype = x.ttype; c.tby = x.tby; }
    if(!c.bdr && x.bdr) c.bdr = x.bdr;
    if(!c.cid && x.cid) c.cid = x.cid;   // 12-08: HubSpot company id (rtb_hit_stage.company_id) so the name opens the record
  });
  // 11-27: a company with any JF hit in the period counts for JF, even if it also hit the CST engine that period
  // (before, the highest segment won, so a JF hit with no page + a CST hit was counted as CST only: 5 in October).
  // 12-02 (Vianney): CST cross-seeds (MSPs seen on CST pages, routed by JF Step 2) are JF hits. View "all" = every hit our
  // engine received; "jf" = companies with any JF-site hit; "cst" = companies that only came in as cross-seeds.
  const all = [...by.values()], jfSite = c=>[...c.segs].some(s=>s!==2);
  const jf = S.site==="all" ? all : S.site==="cst" ? all.filter(c=>!jfSite(c)) : all.filter(jfSite);
  // 11-24: MSPs that HubSpot has since flagged not-MSP or permanently excluded are not MSPs (the fishing queue skips them too)
  const later = jf.filter(c=>c.cls==="msp" && D.flags.has(c.dom) && (D.flags.get(c.dom) & (HF.NONMSP|HF.EXCL)));
  later.forEach(c=>{ c.cls = "later"; });
  const msp = jf.filter(c=>c.cls==="msp");
  const today = torNow();
  msp.forEach(c=>{
    const b = BK[c.stage||""] || BK[""]; c.how = b.how;
    const fl = D.flags.has(c.dom) ? D.flags.get(c.dom) : null;
    c.otherLine = fl!=null && (fl & HF.FOUND) && !(fl & HF.JFLINE);   // a CST company: not the JF queue's job
    if(c.otherLine) c.how = "out";
    c.hitMs = Date.parse(c.at || (c.first+"T12:00:00-05:00"));
    c.touchMs = c.touch ? Date.parse(c.touch) : null;
    // 11-25: the visit was the booking itself (booked in the 3 days before the hit reached us, or within 2 hours after,
    // with no rep touch first). That's an inbound booking, not an RTB lead: not routed, not counted as hit -> booked.
    const bk = D.books.get(c.dom) || [];
    c.selfBook = bk.some(x=>x.t >= c.hitMs - 3*864e5 && x.t <= c.hitMs + 2*36e5 && !(c.touchMs && c.touchMs < x.t));
    if(c.selfBook) c.how = "out";
    const tv = ((D.down.get(c.dom)||{}).t||[]).filter(d=>d>=c.first)[0] || null;
    c.tvl = tv;
    // 12-03: "stamp" = queued for TVL (To Do) but never marked RTB active: Step 2's company stamp failed (Dec 1-3 bug), so
    // the fishing queue (needs RTB active + intent) never showed it. Before, these read as "not queued: deal or booked call".
    c.tvlState = c.how!=="tvl" || tv ? "" : fl==null ? "unk" : !(fl & HF.FOUND) ? "noco" : !(fl & HF.ACTIVE) ? ((fl & HF.TODO) ? "stamp" : "notq")
      : (fl & HF.TODO) && (fl & HF.INTENT) ? "queue" : (fl & HF.TODO) ? "notq" : "prior";
    c.handed = c.how==="dm" ? c.first : c.how==="tvl" ? (tv || (c.tvlState==="prior" ? c.first : null)) : null;
    c.waitTvl = c.tvlState==="queue" || c.tvlState==="unk";
    c.biz =c.touchMs ? bizMins(c.hitMs, c.touchMs) : null;
    // open clock for untouched ones (business time since the hit, up to now)
    c.bizOpen = c.touchMs ? null : bizMins(c.hitMs, Date.now());
    c.fast = c.biz != null && c.biz <= 9*60;
    c.dueYet = c.bizOpen == null || c.bizOpen > 9*60;   // has a full business day passed (or been touched)?
    c.booked = !c.selfBook && bk.some(x=>x.t > c.hitMs && days(c.first, x.d) <= BOOK_DAYS);
  });
  const act = msp.filter(c=>c.how!=="out"), bookable = msp.filter(c=>!NO_BOOK.has(c.stage||"") && !c.selfBook);
  const stuck = k => act.filter(c=>c.tvlState===k);
  return { p, today, vis:visitors(p), all, jf, msp, later, resent:jf.filter(c=>c.resent), non:jf.filter(c=>c.cls==="non"), act,
    other:msp.filter(c=>c.otherLine && !c.selfBook), self:msp.filter(c=>c.selfBook), notq:stuck("notq"), noco:stuck("noco"), prior:stuck("prior"), stamp:stuck("stamp"),
    handed:act.filter(c=>c.handed), waiting:act.filter(c=>c.waitTvl),
    worked:act.filter(c=>c.touchMs), fast:act.filter(c=>c.fast), due:act.filter(c=>c.dueYet),
    bookable, booked:bookable.filter(c=>c.booked) };
}
/* ---------- the product side for one period: every company the product team identified on this site ---------- */
function srcCohort(p){
  const by = new Map();
  S.data.src.forEach(r=>{
    // 12-02: "all" = everything identified on the JF site + the MSPs identified on the CST site (CST-site non-MSPs are CST's prospects)
    if((S.site==="all" ? !(r.site==="jf" || (r.f & F.MSP)) : r.site!==S.site) || r.d < p.start || r.d > p.end) return;
    let c = by.get(r.dom);
    // 12-07: CST-site rows carry a CST page group (201-212); outside the CST view they all sit under "CST site (cross-seeds)" (98)
    const rpg = S.site!=="cst" && r.pg > 200 ? 98 : r.pg;
    if(!c){ c = {dom:r.dom, first:r.d, srcs:new Set(), f0:r.f, f:0, days:0, pg0:rpg}; by.set(r.dom, c); }
    c.days++; c.f |= r.f; (c.sites = c.sites || new Set()).add(r.site); r.srcs.forEach(s=>c.srcs.add(s));
    // 12-04: page group = the first page of the company's first day in the period (a JF-site page wins over a CST one that day)
    if(r.d < c.first){ c.first = r.d; c.f0 = r.f; c.pg0 = rpg; }
    else if(r.d===c.first && r.site==="jf" && c.pg0===98) c.pg0 = rpg;
  });
  const all = [...by.values()];
  all.forEach(c=>{
    c.msp = !!(c.f & F.MSP);
    c.seen = !!(c.f0 & F.SEEN);                     // visited on an earlier day, before its first hit in this period
    c.lead = !!(c.f0 & F.LEAD);                     // already a lead in the product DB: the bridge never forwards it
    c.email = !!(c.f & F.EMAIL);
    c.reached = !!(c.f & (F.JF|F.CS));
    // 12-03: missed at the time, re-sent to our engine later for a hit in this period (not counted as reached on time)
    const rs = (S.data.resend.get(c.dom) || []).find(r=>r.landed && r.orig >= p.start && r.orig <= p.end);
    c.late = !c.reached && rs ? rs.on : null;
    c.branch = c.lead ? "lead" : c.email ? "email" : "noemail";
    c.ctry = (c.f & F.NA) ? "na" : (c.f & F.OTH) ? "other" : "";   // visitor country from the product hits (11-27)
    // 11-27 resolution: how well we know this company. person = the product named the visitor (person email);
    // found = no person from the product, but a contact was added later (Clay enrichment or TVL); none = still no contact.
    // tvl = verified by TVL and the rep was told (BDR digest "TVL added").
    const dn = S.data.down.get(c.dom) || {t:[], c:[]};
    c.tvlDone = dn.t.some(d=>d>=c.first);
    c.res = c.email ? "person" : (c.tvlDone || dn.c.some(d=>d>=c.first)) ? "found" : "none";
  });
  const msp = all.filter(c=>c.msp);
  // 11-27: came back within the period = hits on 2+ different (Toronto) days in it, whatever happened before the period
  return { all, seen:all.filter(c=>c.seen), back:all.filter(c=>c.days>=2), msp, non:all.filter(c=>!c.msp),
    na:all.filter(c=>c.ctry==="na"), noCtry:all.filter(c=>!c.ctry), abroad:all.filter(c=>c.ctry==="other"),
    person:msp.filter(c=>c.res==="person"), found:msp.filter(c=>c.res==="found"), none:msp.filter(c=>c.res==="none"), tvl:msp.filter(c=>c.tvlDone),
    personAll:all.filter(c=>c.res==="person"),
    lead:msp.filter(c=>c.branch==="lead"), noemail:msp.filter(c=>c.branch==="noemail"), email:msp.filter(c=>c.branch==="email"),
    reached:msp.filter(c=>c.reached), late:msp.filter(c=>c.late) };
}
/* ---------- trend (JF site): one point per period, oldest -> newest ---------- */
const FIX_DAY = "2026-11-24";   // bridge + Step 1 fixes went live (repeat visitors, company-only hits, bridge posts)
function trend(){
  const keep = S.site; S.site = "all";
  const P = periods().slice(0, S.view==="week" ? 12 : 12).reverse();
  const rows = P.map(p=>{ const y = srcCohort(p), x = cohort(p);
    const r = (a,b) => b ? Math.round(100*a/b) : null;
    return { p, label: S.view==="week" ? lbl(p.start) : S.view==="quarter" ? p.label.slice(0,2) : MON[+p.start.slice(5,7)-1], so: p.end >= torNow(),
      fix: p.start <= FIX_DAY && p.end >= FIX_DAY, after: p.start > FIX_DAY,
      msp: y.msp.length, reached: y.reached.length, reachPct: r(y.reached.length, y.msp.length),
      workPct: r(x.worked.length, x.act.length), fastPct: r(x.fast.length, x.due.length), bookPct: r(x.booked.length, x.bookable.length),
      n: { act:x.act.length, due:x.due.length, book:x.bookable.length, worked:x.worked.length, fast:x.fast.length, booked:x.booked.length } }; });
  S.site = keep;
  return rows;
}
function chartSvg(id, rows, series, pct){
  const W = S.chartW || 560, H = 240, ml = 38, mr = 92, mt = 24, mb = 26, n = rows.length;
  const vals = series.flatMap(s=>rows.map(r=>r[s.k])).filter(v=>v!=null);
  let top = pct ? 100 : Math.max(4, ...vals);
  if(!pct){ const raw = top/4, m = Math.pow(10, Math.floor(Math.log10(raw))), st = [1,2,2.5,5,10].map(k=>k*m).find(k=>k>=raw); top = st*4; }   // 4 whole-number gridlines
  const iw = W-ml-mr, ih = H-mt-mb, step = n>1 ? iw/(n-1) : 0;
  const X = i => ml + (n>1 ? i*step : iw/2), Y = v => mt + ih - ih*v/top;
  let s = '<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+h(series.map(x=>x.name).join(", "))+' by '+UNIT()+'">';
  for(let t=0; t<=4; t++){ const v = top*t/4, y = Y(v);
    s += '<line class="grid" x1="'+ml+'" x2="'+(W-mr)+'" y1="'+y+'" y2="'+y+'"/><text x="'+(ml-6)+'" y="'+(y+4)+'" text-anchor="end">'+(pct?Math.round(v)+"%":Math.round(v))+'</text>'; }
  const lw = Math.max(...rows.map(r=>r.label.length+1)) * 6.5 + 12;   // rough label width, so x labels never collide
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / lw) + 1)));
  rows.forEach((r,i)=>{ if((n-1-i) % every === 0) s += '<text x="'+X(i)+'" y="'+(H-8)+'" text-anchor="middle">'+h(r.label)+(r.so?"*":"")+'</text>'; });
  const fi = rows.findIndex(r=>r.fix), ai = rows.findIndex(r=>r.after);
  const mi = fi >= 0 ? fi : ai;
  if(mi >= 0){ const x = X(mi) - (fi >= 0 ? 0 : step/2);
    s += '<line class="fix" x1="'+x+'" x2="'+x+'" y1="'+(mt-6)+'" y2="'+(mt+ih)+'"/><text class="fixl" x="'+(x+4)+'" y="'+(mt-9)+'">Fixes live Nov 24</text>'; }
  const ends = [];
  // the period still in progress is drawn dashed with hollow points: its numbers are not final
  const live = rows.length && rows[n-1].so ? n-1 : -1;
  series.forEach(se=>{
    let d = "", pen = false, dl = "";
    rows.forEach((r,i)=>{ const v = r[se.k]; if(v==null){ pen = false; return; }
      if(i===live){ for(let j=i-1;j>=0;j--) if(rows[j][se.k]!=null){ dl = 'M'+X(j).toFixed(1)+' '+Y(rows[j][se.k]).toFixed(1)+'L'+X(i).toFixed(1)+' '+Y(v).toFixed(1); break; } return; }
      d += (pen?"L":"M")+X(i).toFixed(1)+" "+Y(v).toFixed(1); pen = true; });
    s += '<path d="'+d+'" fill="none" stroke="var('+se.c+')" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>';
    if(dl) s += '<path d="'+dl+'" fill="none" stroke="var('+se.c+')" stroke-width="2" stroke-dasharray="3 4" stroke-linecap="round"/>';
    rows.forEach((r,i)=>{ const v = r[se.k]; if(v!=null) s += i===live
      ? '<circle cx="'+X(i)+'" cy="'+Y(v)+'" r="4" fill="var(--panel)" stroke="var('+se.c+')" stroke-width="2"/>'
      : '<circle cx="'+X(i)+'" cy="'+Y(v)+'" r="4" fill="var('+se.c+')" stroke="var(--panel)" stroke-width="2"/>'; });
    for(let i=n-1;i>=0;i--){ if(rows[i][se.k]!=null){ ends.push({y:Y(rows[i][se.k]), t:(pct?rows[i][se.k]+"% ":rows[i][se.k]+" ")+se.short}); break; } }
  });
  // end labels: keep 14px apart and inside the plot
  ends.sort((a,b)=>a.y-b.y);
  for(let i=1;i<ends.length;i++) if(ends[i].y - ends[i-1].y < 14) ends[i].y = ends[i-1].y + 14;
  const over = ends.length ? ends[ends.length-1].y - (mt+ih) : 0;
  if(over > 0) ends.forEach(e=>e.y -= over);
  ends.forEach(e=>{ s += '<text class="end" x="'+(W-mr+8)+'" y="'+(e.y+4)+'">'+h(e.t)+'</text>'; });
  s += '<line class="xh" x1="0" x2="0" y1="'+mt+'" y2="'+(mt+ih)+'"/>';
  rows.forEach((r,i)=>{ const w = n>1 ? step : iw; s += '<rect class="hit" data-c="'+id+'" data-i="'+i+'" x="'+(X(i)-w/2)+'" y="'+mt+'" width="'+w+'" height="'+ih+'"/>'; });
  return s + '</svg>';
}
const TREND_COUNT = [ {k:"msp", name:"Scored MSP by the product", short:"MSPs", c:"--c-msp"}, {k:"reached", name:"Reached our engine", short:"reached", c:"--c-reach"} ];
const TREND_RATE = [ {k:"reachPct", name:"Reached our engine", short:"reached", c:"--c-reach"}, {k:"workPct", name:"Worked by a rep", short:"worked", c:"--c-work"},
  {k:"fastPct", name:"Worked within 1 business day", short:"≤1 day", c:"--c-fast"}, {k:"bookPct", name:"Booked a call", short:"booked", c:"--c-book"} ];
function trendHtml(){
  const rows = trend(); S.trendRows = rows; const unit = UNIT();
  // draw each chart at its real width so text stays 11px (two side by side when there is room)
  const bw = ($("wfBody").clientWidth || 800), cols = bw >= 2*420 + 12 ? 2 : 1;
  S.chartW = Math.max(300, Math.round((bw - (cols-1)*12) / cols - 30));
  const legend = L => '<div class="wf-legend">'+L.map(s=>'<span><i style="background:var('+s.c+')"></i>'+h(s.name)+'</span>').join("")+'</div>';
  const tbl = '<details class="wf-data"><summary>Show the numbers</summary><div class="table-wrap"><table class="wf-tbl small"><thead><tr><th>'+(unit==="week"?"Week of":unit==="quarter"?"Quarter":"Month")+'</th><th>MSPs</th><th>Reached</th><th>Reached %</th><th>Worked %</th><th>≤1 business day %</th><th>Booked %</th></tr></thead><tbody>'+
    rows.slice().reverse().map(r=>'<tr><td>'+h(r.label)+(r.so?" (so far)":"")+(r.fix?" · fixes live":"")+'</td><td>'+r.msp+'</td><td>'+r.reached+'</td><td>'+(r.reachPct??"–")+(r.reachPct!=null?"%":"")+'</td><td>'+(r.workPct??"–")+(r.workPct!=null?"%":"")+'</td><td>'+(r.fastPct??"–")+(r.fastPct!=null?"%":"")+'</td><td>'+(r.bookPct??"–")+(r.bookPct!=null?"%":"")+'</td></tr>').join("")+'</tbody></table></div></details>';
  return '<div class="wf-trends">'+
    '<div class="wf-chart" data-chart="cnt"><h4>MSPs identified vs reached our engine</h4><p>Companies per '+unit+', JF site + CST cross-seeds</p>'+legend(TREND_COUNT)+chartSvg("cnt", rows, TREND_COUNT, false)+'<div class="wf-tip" role="status"></div></div>'+
    '<div class="wf-chart" data-chart="rate"><h4>Where the rate drops</h4><p>% of the step before, per '+unit+'</p>'+legend(TREND_RATE)+chartSvg("rate", rows, TREND_RATE, true)+'<div class="wf-tip" role="status"></div></div>'+
    '</div>'+tbl;
}
function trendHover(e){
  const t = e.target.closest && e.target.closest("rect.hit"); const card = e.target.closest && e.target.closest(".wf-chart");
  document.querySelectorAll("#wfSec .wf-chart").forEach(c=>{ if(c!==card){ const tp = c.querySelector(".wf-tip"); if(tp) tp.style.display = "none"; const xh = c.querySelector(".xh"); if(xh) xh.style.opacity = 0; } });
  if(!t || !card) return;
  const r = (S.trendRows||[])[+t.dataset.i]; if(!r) return;
  const L = t.dataset.c==="cnt" ? TREND_COUNT : TREND_RATE, pct = t.dataset.c!=="cnt";
  const tip = card.querySelector(".wf-tip"), svg = card.querySelector("svg"), xh = card.querySelector(".xh");
  const cx = +t.getAttribute("x") + (+t.getAttribute("width"))/2; xh.setAttribute("x1", cx); xh.setAttribute("x2", cx); xh.style.opacity = .5;
  tip.innerHTML = '<b>'+h((S.view==="week"?"Week of ":"")+r.label+(r.so?" (so far)":""))+(r.fix||r.after?' · <span style="display:inline;color:var(--ahead)">after fixes</span>':'')+'</b>'+
    L.map(s=>'<span><span style="display:inline"><i style="display:inline-block;width:10px;height:3px;border-radius:2px;background:var('+s.c+');vertical-align:middle;margin-right:5px"></i>'+h(s.name)+'</span><em>'+(r[s.k]==null?"–":r[s.k]+(pct?"%":""))+'</em></span>').join("");
  const box = svg.getBoundingClientRect(), cb = card.getBoundingClientRect(), sx = box.width/(S.chartW || 560);
  tip.style.display = "block";
  let left = box.left - cb.left + cx*sx + 12; if(left + tip.offsetWidth > cb.width - 4) left = box.left - cb.left + cx*sx - tip.offsetWidth - 12;
  tip.style.left = Math.max(4, left)+"px"; tip.style.top = (box.top - cb.top + 8)+"px";
}
// grp: "all" = every visitor, "na" = US + Canada, "nah" = US + Canada with likely bots removed (GA feed, 11-27)
function visitors(p, grp){
  grp = grp || "all";
  const G = S.data.ga, k = p.start+"|"+grp, y = add(torNow(),-1), end = p.end > y ? y : p.end;
  // GA's week / month rows cover the period up to yesterday, so they are the de-duplicated count even for the period in
  // progress (11-27: summing daily uniques overcounted Nov by ~9%)
  const st = s2d(p.start), wk = S.view==="week" && st.getUTCDay()===1, mo = S.view==="month" && p.start.slice(8)==="01";
  if(wk && G.agg.has("w|"+k)) return {...G.agg.get("w|"+k), exact:true};
  if(mo && G.agg.has("m|"+k)) return {...G.agg.get("m|"+k), exact:true};
  // 11-27: anything else (quarter, year to date, custom, a part-month) asks GA for that exact Toronto range on demand
  const rk = p.start+"|"+end, R = S.gaR[rk];
  if(R && R.ok && R.groups && R.groups[grp]) return {s:R.groups[grp].s, u:R.groups[grp].u, exact:true};
  if(!R) gaRange(p.start, end);
  if(!R || R.loading) return {loading:true};
  let s = 0, u = 0, n = 0; G.d.forEach(x=>{ if(x.grp===grp && x.start>=p.start && x.start<=end){ s+=x.s; u+=x.u; n++; } });
  return n ? {s, u, exact:false} : null;
}
function gaRange(from, to){
  const rk = from+"|"+to; if(S.gaR[rk]) return;
  S.gaR[rk] = {loading:true};
  fetch(API+"/rtb-ga?from="+from+"&to="+to, {headers:{Authorization:"Bearer "+token()}, cache:"no-store"})
    .then(r=>r.json().catch(()=>({ok:false}))).then(j=>{ S.gaR[rk] = j && j.ok ? j : {ok:false}; render(); })
    .catch(()=>{ S.gaR[rk] = {ok:false}; render(); });
}
/* ---------- 12-04: by landing page ---------- */
// same path rule as Supabase rtb_page_path(): lower case, no scheme / jumpfactor host, no query, no trailing slash
const pgPath = p => { p = String(p||"").toLowerCase().replace(/^(https?:\/\/)?[a-z0-9.-]*jumpfactor\.net/, "").replace(/[?#].*$/, "").replace(/\/+$/, ""); return p || "/"; };
const pgOf = page => { const q = pgPath(page), g = S.data.PG.find(g=>g.site==="jf" && g.rx && g.rx.test(q)); return g ? g.id : 99; };
// 12-07: CST site pages (GA landing page on cloudsecuretech.com) -> CST page group, same rule as Supabase rtb_cst_page_group()
const cstPgOf = page => { const q = String(page||"").toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "") || "/";
  if(!q.startsWith("/")) return 211; const g = S.data.PG.find(g=>g.site==="cst" && g.rx && g.rx.test(q)); return g ? g.id : 211; };
// GA visitors per page group: Map(group id -> {s, u}); "loading" while the on-demand range is on its way; null = not available
function pageVisitors(p, grp){
  const st = s2d(p.start), wk = S.view==="week" && st.getUTCDay()===1, mo = S.view==="month" && p.start.slice(8)==="01";
  const k = (wk ? "w" : "m")+"|"+p.start+"|"+grp;
  if((wk || mo) && S.data.gapg.has(k)) return S.data.gapg.get(k);
  const y = add(torNow(),-1), end = p.end > y ? y : p.end, R = S.gaR[p.start+"|"+end];
  if(R && R.ok && R.pages && R.pages[grp]){ const m = new Map();
    const of = grp.startsWith("cst_") ? cstPgOf : pgOf;
    R.pages[grp].forEach(([pg, u, s])=>{ const id = of(pg), x = m.get(id) || {s:0, u:0}; x.u += +u||0; x.s += +s||0; m.set(id, x); }); return m; }
  if(!R){ gaRange(p.start, end); return "loading"; }
  return R.loading ? "loading" : null;
}
function pageTablesHtml(p, y){
  const D = S.data; if(!D.PG || !D.PG.length) return "";
  const cst = S.site==="cst", other = cst ? 211 : 99;
  const by = new Map(D.PG.map(g=>[g.id, []]));
  y.all.forEach(c=>{ (by.get(c.pg0) || by.get(other) || []).push(c); });
  // 12-04 PM: base = US + Canada visitors WITHOUT the bot filter: the bot filter drops people behind corporate cloud proxies,
  // the very visitors the product can name a company for, so companies could exceed "bots out" visitors on a page
  // 12-07: the CST view reads the CST site's own GA (property 370771781, grp cst_*)
  const gp = cst ? "cst_" : "", vN = pageVisitors(p, gp+"na"), vH = pageVisitors(p, gp+"nah"), vA = pageVisitors(p, gp+"all"), wait = [vN, vH, vA].includes("loading");
  const vis = (m, id) => id===98 || !m || m==="loading" ? null : ((m.get(id)||{}).u || 0);
  const num = n => n==null ? (wait ? "…" : "–") : n.toLocaleString("en-US");
  const groups = cst ? D.PG.filter(g=>g.site==="cst") : D.PG.filter(g=>g.site==="jf" && (g.id!==98 || S.site==="all"));
  const vc = (...a) => a.join("");   // the visitor columns
  const table = (G, key, title) => {
    let tN = 0, tH = 0, tA = 0, tC = 0, tM = 0, tCv = 0;
    const tr = G.map(g=>{ const L = by.get(g.id) || [], M = L.filter(c=>c.msp).length, n1 = vis(vN, g.id), h1 = vis(vH, g.id), a1 = vis(vA, g.id);
      tC += L.length; tM += M; if(n1!=null){ tN += n1; tCv += L.length; } if(h1!=null) tH += h1; if(a1!=null) tA += a1;
      return '<tr><th scope="row"><button type="button" class="wf-pgbtn" data-step="'+key+g.id+'" aria-expanded="'+(S.open===key+g.id)+'"'+(L.length ? "" : " disabled")+'>'+h(g.name)+'</button>'+(g.note ? '<small>'+h(g.note)+'</small>' : '')+'</th>'+
        vc('<td>'+num(n1)+'</td><td>'+num(h1)+'</td><td>'+num(a1)+'</td>')+'<td>'+L.length.toLocaleString("en-US")+'</td>'+
        vc('<td>'+(n1 ? pct(L.length, n1) : "–")+'</td>')+'<td>'+M+'</td><td>'+pct(M, L.length)+'</td></tr>'; }).join("");
    const tot = '<tr class="tot"><th scope="row">Total<small>visitors added up across the rows</small></th>'+vc('<td>'+num(wait ? null : tN)+'</td><td>'+num(wait ? null : tH)+'</td><td>'+num(wait ? null : tA)+'</td>')+'<td>'+tC.toLocaleString("en-US")+'</td>'+
      vc('<td>'+(tN ? pct(tCv, tN) : "–")+'</td>')+'<td>'+tM+'</td><td>'+pct(tM, tC)+'</td></tr>';
    const open = G.find(g=>S.open===key+g.id);
    return '<h4 class="wf-h4">'+h(title)+'</h4><div class="table-wrap"><table class="wf-tbl"><thead><tr><th>Landing page</th>'+vc('<th>Visitors <small>US + Canada</small></th><th>Bots out <small>of them</small></th><th>All visitors <small>any country</small></th>')+
      '<th>Companies identified</th>'+vc('<th>Identified <small>per visitor</small></th>')+'<th>MSPs</th><th>MSP share <small>of companies</small></th></tr></thead><tbody>'+tr+tot+'</tbody></table></div>'+
      (open ? '<div class="wf-card wf-panel">'+listSrcHtml(by.get(open.id))+'</div>' : "");
  };
  return '<h3 class="wf-h3">By landing page: '+(cst ? 'CST site visitors, companies identified, MSPs' : 'visitors, companies identified, MSPs')+'</h3>'+
    '<p class="wf-lede">Each company counts once, under the first page it hit in the '+UNIT()+'. Click a page to see its companies.</p>'+
    table(groups.filter(g=>g.rel), "pgr", "Key pages with resolution rates")+
    table(groups, "pga", "All landing pages with resolution rates");
}
const median = a => { if(!a.length) return null; const s = a.slice().sort((x,y)=>x-y), m = s.length>>1; return s.length%2 ? s[m] : (s[m-1]+s[m])/2; };
const pct = (a,b) => b ? Math.round(100*a/b)+"%" : "–";

/* ---------- render ---------- */
function render(){
  const body = $("wfBody");
  if(S.err){ body.innerHTML = '<div class="wf-empty"><b>Could not load the JF RTB numbers.</b>'+h(S.err)+'</div>'; return; }
  if(!S.data){ body.innerHTML = '<div class="wf-empty"><b>Loading the JF RTB waterfall…</b></div>'; return; }
  const P = periods(); S.idx = Math.min(Math.max(S.idx,0), P.length-1);
  const p = P[S.idx]; $("wfPeriod").textContent = p.label;
  $("wfPrev").disabled = S.idx >= P.length-1; $("wfNext").disabled = S.idx <= 0;
  const x = cohort(p), y = srcCohort(p), jf = S.site!=="cst", cstOnly = S.site==="cst";   // jf = the GA / JF-site framing applies
  const fastBase = x.due.length;
  const med = median(x.worked.map(c=>c.biz));
  const eng = x.jf;                                                  // what our engine received for this view
  const engMsp = eng.filter(c=>c.cls==="msp");
  const prodMsp = new Set(y.msp.map(c=>c.dom)), fromMsp = eng.filter(c=>prodMsp.has(c.dom)).length;
  // 11-27: the engine count is a different group from "reached" above, so spell out how they connect:
  // the reached MSPs that arrived here, the product non-MSPs (mostly JF directory-page visitors, which post to our
  // engine directly whatever the product scored), and anything the product did not see this period.
  const prodAll = new Set(y.all.map(c=>c.dom)), engOther = eng.filter(c=>!prodMsp.has(c.dom));
  const engNon = engOther.filter(c=>prodAll.has(c.dom)), engDir = engNon.filter(c=>c.segs.has(3)).length, engUnseen = engOther.length - engNon.length;
  const engDoms = new Set(eng.map(c=>c.dom)), inEng = y.reached.filter(c=>engDoms.has(c.dom)).length;
  const viaOther = y.reached.length - inEng;   // reached us, but through the other site's engine (cross-seeds)
  const engLate = eng.filter(c=>c.resent).length;   // 12-03: missed at the time, re-sent later (counted back on the hit day)
  // 12-07 (Vianney: "all of them should actually be MSPs, but if they are removed for other reasons that's OK"): what the
  // product said about each company our engine received, and why each one is not workable, so the two can be spot-checked
  eng.forEach(c=>{ c.prod = prodMsp.has(c.dom) ? "msp" : prodAll.has(c.dom) ? "non" : "unseen"; });
  const isFlag = c => c.cls==="later" && !(S.data.flags.get(c.dom) & HF.EXCL);
  const NW = { non:eng.filter(c=>c.cls==="non"), flag:eng.filter(isFlag),
    out:eng.filter(c=>(c.cls==="later" && !isFlag(c)) || c.cls==="client"),
    unc:eng.filter(c=>c.cls!=="msp" && c.cls!=="non" && c.cls!=="later" && c.cls!=="client") };
  const uncSet = new Set(NW.unc), disagree = eng.filter(c=>c.prod==="msp" && (c.cls==="non" || isFlag(c) || uncSet.has(c)));
  const mspOffDay = fromMsp - inEng - eng.filter(c=>c.resent && prodMsp.has(c.dom)).length;   // product MSPs received on a different day
  const recvSub = [inEng+" of the "+y.reached.length+" MSPs above"+(viaOther > 0 ? " ("+viaOther+" reached us through "+(cstOnly ? "a JF-site hit" : "a CST-site hit")+" instead)" : ""),
    engLate ? "+ "+engLate+" re-sent later ("+resentOn(eng)+"): missed at the time, counted back on their hit day" : "",
    mspOffDay > 0 ? "+ "+mspOffDay+" product MSP"+(mspOffDay===1 ? "" : "s")+" that reached us on a different day from the product's hit" : "",
    engNon.length ? "+ "+engNon.length+" the product scored not MSP"+(jf && engDir ? " ("+(engDir===engNon.length ? "all" : engDir)+" from the JF directory pages, which post to our engine directly)" : "") : "",
    engUnseen ? "+ "+engUnseen+" the product did not identify this period" : ""].filter(Boolean).join(" ");
  const back = L => L.filter(c=>c.reached || c.late).length;
  const reachTone = y.msp.length ? (y.reached.length/y.msp.length >= .9 ? "ahead" : "behind") : "";
  const tiles = [
    {n:y.all.length, l:"Companies identified", s:y.msp.length+" scored MSP by the product team"},
    {n:pct(y.reached.length, y.msp.length), l:cstOnly ? "MSPs that reached us as cross-seeds" : "MSPs that reached our engine", s:y.reached.length+" of "+y.msp.length+" identified MSPs"+(y.late.length ? " · +"+y.late.length+" re-sent later ("+resentOn(y.late, "late")+")" : ""), tone:reachTone},
  ].concat([
    {n:pct(x.worked.length, x.act.length), l:"Worked by a rep", s:x.worked.length+" of "+x.act.length+" routable MSPs", tone:x.act.length ? (x.worked.length/x.act.length >= .8 ? "ahead" : "behind") : ""},
    {n:pct(x.fast.length, fastBase), l:"Worked within 1 business day", s:fastBase ? x.fast.length+" of "+fastBase+" past their first business day" : "none due yet", tone:fastBase ? (x.fast.length/fastBase >= .8 ? "ahead" : "behind") : ""},
    {n:med==null ? "–" : fmtBiz(med), l:"Median time to first touch", s:"business time, 9 to 6 ET, weekdays"},
    {n:pct(x.booked.length, x.bookable.length), l:"Hit → call booked", s:x.booked.length+" of "+x.bookable.length+" (live deals, clients, DQ left out)"},
  ]);
  const vis = x.vis;
  const bySrc = {}; y.all.forEach(c=>c.srcs.forEach(s=>bySrc[s]=(bySrc[s]||0)+1));
  const srcLine = Object.keys(bySrc).sort().map(k=>k.replace(/^SRC-/,"")+" "+bySrc[k]).join(" · ");
  const P1 = y.all.length, P2 = Math.max(1, eng.length);
  // 11-27: visitors are people and identified companies are companies, so no percentage links the two. We show the
  // visitor counts we care about (US + Canada, bots removed), then the companies identified as a plain count.
  const visNa0 = jf ? visitors(p, "na") : null, visH0 = jf ? visitors(p, "nah") : null;
  // while the on-demand GA range is loading, the visitor rows show "…" instead of numbers
  const gaWait = !!((vis && vis.loading) || (visNa0 && visNa0.loading) || (visH0 && visH0.loading));
  const ok = v => v && !v.loading ? v : null, visOk = ok(vis), visNa = ok(visNa0), visH = ok(visH0);
  const VW = n => visOk && visOk.u ? Math.max(2, Math.round(100*n/visOk.u)) : 2;
  const lost = y.msp.length - y.reached.length - y.late.length;
  const lostWhy = [back(y.lead) < y.lead.length ? (y.lead.length-back(y.lead))+" already a lead in the product DB" : "",
    back(y.noemail) < y.noemail.length ? (y.noemail.length-back(y.noemail))+" with no contact email (sent to Clay only)" : "",
    back(y.email) < y.email.length ? (y.email.length-back(y.email))+" with an email but dropped by Step 1" : ""].filter(Boolean).join(", ");
  // 11-27: who found each company, and why a company-only MSP has no contact yet (lost before the engine, already known in
  // HubSpot, not a target after all, or genuinely still waiting)
  const srcOf = L => { const m = {}; L.forEach(c=>c.srcs.forEach(s=>m[s]=(m[s]||0)+1)); const k = Object.keys(m).sort();
    return k.length ? " · By source: "+k.map(s=>s.replace(/^SRC-/,"")+" "+m[s]).join(" · ") : ""; };
  const engBy = new Map(x.jf.map(c=>[c.dom, c])), noC = {lost:[], known:[], not:[], wait:[]};
  y.none.forEach(c=>{ const e = engBy.get(c.dom);
    if(!c.reached && !c.late) noC.lost.push(c);
    else if(e && (e.cls==="later" || e.cls==="non" || e.cls==="unclear")) noC.not.push(c);
    else if(e && (e.cls==="client" || e.how==="dm" || e.how==="out" || e.tvlState==="prior")) noC.known.push(c);
    else noC.wait.push(c); });
  // 12-03 (Vianney: "the website traffic ... table is a little bit confusing"; "any exclusions just need to be really clear"):
  // the top is now a short flow (people -> companies -> MSPs -> reached us), one bar for how well we know each MSP, and every
  // company that stops is listed under a named reason in "Excluded, and why".
  const D = S.data;
  y.msp.forEach(c=>{ c.why = c.reached ? "" : c.late ? "re-sent "+lbl(c.late) : c.first >= FIX_DAY ? "no reason recorded"
    : c.lead ? "already a lead in the product DB" : !c.email ? "no contact email" : "dropped by Step 1"; });
  const steps = [
    {k:"recv", l:(cstOnly ? "Cross-seeds received" : "Companies received by the engine")+(engLate ? " · incl. "+engLate+" re-sent" : ""), n:eng.length, list:eng, max:P2,
      sub:recvSub},
    {k:"msp", l:"Workable MSPs (passed our check, not excluded or a client)", n:engMsp.length, of:eng.length, list:engMsp, max:P2, base:eng,
      inTxt:"Companies our check confirmed are MSPs serving small and mid-sized businesses, not excluded and not already a client.",
      outTxt:"Companies that reached our engine but are not MSPs we can sell to, grouped by the reason. Quotes are what our automatic check read on their website.",
      sub:(eng.length-engMsp.length)+" not workable: "+[NW.non.length+" our check says not an MSP or not ICP"+(NW.non.filter(c=>c.ck==="vendor"||c.ck==="public").length ? " (incl. "+NW.non.filter(c=>c.ck==="vendor").length+" vendors, "+NW.non.filter(c=>c.ck==="public").length+" universities or government)" : ""),
        NW.flag.length ? NW.flag.length+" flagged not MSP in HubSpot" : "",
        NW.out.length ? NW.out.length+" MSPs we don't work (permanently excluded or a client)" : "",
        NW.unc.length ? NW.unc.length+" unclear or not classified" : ""].filter(Boolean).join(" · ")+
        (disagree.length ? ". "+disagree.length+" of them the product scored MSP: see Spot check below" : "")},
  ].concat([
    {k:"act", l:"Routable to a rep", n:x.act.length, of:x.msp.length, list:x.act, max:P2, base:x.msp,
      inTxt:"Workable MSPs that go to a rep: not booked already, not CST's, not a DQ'd deal.",
      outTxt:"Workable MSPs that don't go to a rep, and why.",
      sub:(x.msp.length-x.act.length)+" MSPs not routed: each is named under Excluded, and why"},
    {k:"handed", l:"Handed to a rep", n:x.handed.length, of:x.act.length, list:x.handed, max:P2, base:x.act,
      inTxt:"The rep has been told, with contacts to call.", outTxt:"Routable MSPs the rep hasn't been handed yet, and where each one is stuck.", why:c=>handedTxt(c),
      sub:[x.waiting.length ? x.waiting.length+" in the fishing queue" : "none in the fishing queue",
           x.notq.length ? x.notq.length+" not queued (deal or booked call)" : "",
           x.noco.length ? x.noco.length+" with no HubSpot company" : "",
           x.prior.length ? x.prior.length+" verified before the hit" : "",
           x.stamp.length ? x.stamp.length+" never entered the fishing queue (Step 2 bug, Dec 1 to 3)" : ""].filter(Boolean).join(" · "),
      warn:x.waiting.length + x.noco.length + x.stamp.length},
    {k:"worked", l:"Worked (call, email or meeting after the hit)", n:x.worked.length, of:x.act.length, list:x.worked, max:P2, base:x.act,
      inTxt:"A rep called, emailed or met them after the hit.", outTxt:"Routable MSPs no rep has touched yet.",
      why:c=>"No call, email or meeting yet"+(c.bizOpen!=null ? " ("+fmtBiz(c.bizOpen)+" open)" : ""), sub:(x.act.length-x.worked.length)+" with no touch yet"},
    {k:"fast", l:"Worked within 1 business day", n:x.fast.length, of:fastBase, list:x.fast, max:P2, base:x.due,
      inTxt:"First rep touch within 1 business day of the hit (9 to 6 ET, weekdays).", outTxt:"MSPs whose first business day has passed without a touch inside it.",
      why:c=>c.touchMs ? "First touch took "+fmtBiz(c.biz) : "No touch yet", sub:"of the "+fastBase+" whose first business day has passed"},
    {k:"booked", l:"Booked a call after the hit (within 90 days)", n:x.booked.length, of:x.bookable.length, list:x.booked, max:P2, base:x.bookable,
      inTxt:"Booked a call within 90 days of the hit.", outTxt:"MSPs that could book but haven't yet.", why:c=>c.touchMs ? "Worked, no call booked yet" : "Not worked yet, no call booked",
      sub:"of "+x.bookable.length+" not already a live deal, client, DQ or booked on the visit"},
  ]).filter(Boolean);
  const stepRow = s => {
    if(s.div) return '<li class="wf-div" aria-hidden="false">'+h(s.div)+'</li>';
    const w = s.w!=null ? s.w : Math.max(2, Math.round(100*(s.n||0)/Math.max(1, s.max||1)));
    return '<li class="wf-step'+(s.cls?" "+s.cls:"")+'">'+
      '<button type="button" class="wf-stepbtn" data-step="'+s.k+'"'+(s.noList?" disabled":"")+' aria-expanded="'+(S.open===s.k)+'">'+
      '<span class="wf-l">'+h(s.l)+(s.sub?'<small class="'+(s.warn?"warn":"")+'">'+h(s.sub)+'</small>':'')+'</span>'+
      '<span class="wf-bar"><span style="width:'+w+'%"></span></span>'+
      '<span class="wf-n">'+(s.n==null?"–":Number(s.n).toLocaleString("en-US"))+(s.of!=null?'<small>'+pct(s.n, s.of)+'</small>':'')+'</span></button>'+
      (S.open===s.k ? (s.src ? listSrcHtml(s.list) : listHtml(s.list, s.k, s, s.why || exLabel)) : "")+'</li>';
  };
  /* ---------- 12-03: website -> companies -> MSPs -> reached us ---------- */
  const num = n => n==null ? "–" : typeof n==="number" ? n.toLocaleString("en-US") : h(n);
  const card = (k, n, title, lines, tone) => '<div class="wf-fc'+(tone ? " "+tone : "")+'">'+
    (k ? '<button type="button" class="wf-fcbtn" data-step="'+k+'" aria-expanded="'+(S.open===k)+'">' : '<div class="wf-fcbtn">')+
    '<span class="wf-fcn">'+num(n)+'</span><span class="wf-fct">'+h(title)+'</span>'+
    lines.filter(Boolean).map(l=>'<span class="wf-fcs">'+h(l)+'</span>').join("")+(k ? '</button>' : '</div>')+'</div>';
  const arrow = t => '<div class="wf-arr"><span>'+h(t)+'</span></div>';
  const mspTone = y.msp.length ? (y.reached.length/y.msp.length >= .9 ? "ahead" : "behind") : "";
  const missed = y.msp.filter(c=>c.why && !c.late);
  const coL = S.site==="all" ? y.all.filter(c=>c.sites.has("jf")) : y.all, coN = coL.length, cstOnlyMsp = y.all.length - coN;
  const flowLists = {fco:coL, fmsp:y.msp, freach:y.reached};
  const flowHtml = '<div class="wf-flow'+(jf ? "" : " n3")+'">'+
    // 12-04 PM: US + Canada visitors, before the bot filter: that filter also drops people whose company network runs through a
    // cloud proxy, the very visitors the product names companies for, so it made companies look bigger than the visitors
    (jf ? card("", visNa ? visNa.u : gaWait ? "…" : null, "People on our site we can sell to", [
        visOk ? visOk.u.toLocaleString("en-US")+" unique visitors in total" : gaWait ? "Asking Google Analytics…" : "Google Analytics not loaded",
        visOk && visNa ? (visOk.u-visNa.u).toLocaleString("en-US")+" outside the US and Canada left out" : "",
        visNa && visH ? (visNa.u-visH.u).toLocaleString("en-US")+" of them look like bots or cloud proxies (kept: real company networks often do)" : "",
        "Visits that landed on blog posts, careers or jobs pages left out",
        "Source: Google Analytics, jumpfactor.net"]) +
      arrow("Not a conversion: one company can be many people, and only some companies get identified") : "")+
    // 12-04 PM: in the All view the box counts JF-site companies only, so it compares with the JF visitors above;
    // MSPs seen only on the CST site never visited jumpfactor.net and join at the MSP step
    card("fco", coN, cstOnly ? "Companies identified on the CST site" : "Companies identified", [
        cstOnlyMsp ? "Plus "+cstOnlyMsp+" MSPs seen only on the CST site (no visit to our site), added at the MSP step" : "",
        y.seen.length.toLocaleString("en-US")+" had visited before, "+y.back.length+" came back another day this "+UNIT(),
        srcLine ? "By source: "+srcLine : ""])+
    arrow(y.non.length.toLocaleString("en-US")+" not MSPs: not ours to work (CST's prospects), so not sent")+
    card("fmsp", y.msp.length, "MSPs", [pct(y.msp.length - cstOnlyMsp, coN)+" of the companies, scored by the product"+(cstOnlyMsp ? " (+"+cstOnlyMsp+" CST-only)" : ""),
        "visitor named for "+y.person.length+" of them"])+
    arrow(missed.length ? missed.length+" never reached us: named under Excluded, and why" : y.late.length ? "every other MSP was re-sent later" : "every MSP reached us")+
    card("freach", y.reached.length, cstOnly ? "Reached us as cross-seeds" : "Reached our engine", [
        pct(y.reached.length, y.msp.length)+" of the MSPs, logged within 3 days of the hit",
        y.late.length ? "+"+y.late.length+" missed, then re-sent later ("+resentOn(y.late, "late")+")" : ""], mspTone)+
    '</div>'+(flowLists[S.open] ? '<div class="wf-card wf-panel">'+listSrcHtml(flowLists[S.open])+'</div>' : "");
  /* ---------- 12-03: how well we know each MSP (one bar; every segment opens its list) ---------- */
  const KNOW = [
    {k:"kperson", l:"Visitor named by the product", L:y.person, c:"var(--c-msp)", tip:"The product named the visitor (a person email)."},
    {k:"kfound",  l:"Contact found afterwards", L:y.found, c:"var(--c-work)", tip:"Company only from the product; we found a contact through Clay enrichment or TVL."},
    {k:"kknown",  l:"Contacts already in HubSpot", L:noC.known, c:"var(--c-book)", tip:"Live or missed deal, client, closed deal, or verified before this visit: the rep already has people to call."},
    {k:"kwait",   l:"Reached us, nobody to call yet", L:noC.wait, c:"var(--c-fast)", warn:true, tip:"Waiting in the fishing queue, or not queued."},
    {k:"klost",   l:"Never reached us", L:noC.lost, c:"var(--behind)", warn:true, tip:"Company only and never reached our engine, so nobody looked for contacts."},
    {k:"knot",    l:"Not a target after all", L:noC.not, c:"var(--fill-soft)", tip:"Flagged not MSP in HubSpot after the hit, or our own check said not MSP or unclear."},
  ];
  const knowL = Object.fromEntries(KNOW.map(g=>[g.k, g.L]).concat([["ktvl", y.tvl]]));
  const knowHtml = y.msp.length ? '<div class="wf-card wf-know"><h4>How well we know the '+y.msp.length+' MSPs</h4>'+
    '<div class="wf-stack" role="img" aria-label="'+h(KNOW.map(g=>g.l+" "+g.L.length).join(", "))+'">'+
      KNOW.filter(g=>g.L.length).map(g=>'<span style="flex:'+g.L.length+';background:'+g.c+'" title="'+h(g.l+": "+g.L.length+" ("+pct(g.L.length, y.msp.length)+")")+'"></span>').join("")+'</div>'+
    '<div class="wf-legend">'+KNOW.map(g=>'<button type="button" class="wf-chip'+(g.warn && g.L.length ? " warn" : "")+'" data-step="'+g.k+'" aria-expanded="'+(S.open===g.k)+'" title="'+h(g.tip)+'"'+(g.L.length ? "" : " disabled")+'>'+
      '<i style="background:'+g.c+'"></i>'+h(g.l)+' <b>'+g.L.length+'</b><small>'+pct(g.L.length, y.msp.length)+'</small></button>').join("")+
      '<button type="button" class="wf-chip plain" data-step="ktvl" aria-expanded="'+(S.open==="ktvl")+'" title="Triple-verified contacts; the rep is told by the BDR digest. MSPs with a live deal or a booked call go to their rep without TVL.">Contacts verified (TVL) and handed to a rep <b>'+y.tvl.length+'</b><small>'+pct(y.tvl.length, y.msp.length)+'</small></button></div>'+
    (knowL[S.open] ? listSrcHtml(knowL[S.open]) : "")+'</div>' : "";
  /* ---------- 12-03: excluded, and why (every company that stops, under one named reason) ---------- */
  const BEFORE = [
    {k:"xlead", l:"Already a lead in the product's database", f:c=>c.why==="already a lead in the product DB", sub:"Repeat visitor. Before Nov 24 the bridge (n8n tchdb48F6TpJ4081) never forwarded companies already in its leads table. Fixed Nov 24."},
    {k:"xmail", l:"No contact email", f:c=>c.why==="no contact email", sub:"Before Nov 24 the bridge sent company-only MSPs to Clay only; they reached us only if Clay sent them back. Fixed Nov 24."},
    {k:"xstep1", l:"Had an email, dropped by Step 1", f:c=>c.why==="dropped by Step 1", sub:"Before Nov 24 Step 1 dropped some bridge posts. Fixed Nov 24."},
    {k:"xnone", l:"No reason recorded", f:c=>c.why==="no reason recorded", warn:true, sub:"Missed after the Nov 24 fixes, with nothing in the logs to say why. These need a look."},
  ].map(r=>({...r, L:missed.filter(r.f)}));
  const NONK = {vendor:"xvendor", public:"xpublic", enterprise:"xent", notit:"xnotit"}, UNCK = {held:"xheld", error:"xerr", cannot:"xcannot"};
  const exWhy = c => c.cls==="non" ? (NONK[c.ck] || "xnon") : c.cls==="later" ? ((D.flags.get(c.dom) & HF.EXCL) ? "xperm" : "xflag") : c.cls==="client" ? "xclient"
    : c.cls!=="msp" ? (UNCK[c.ck] || "xunclear") : c.selfBook ? "xself" : c.otherLine ? "xcst" : c.stage==="client" ? "xclient" : c.stage==="dq_deal" ? "xdq"
    : c.stage==="cst_deal" ? "xcstdeal" : "xunchk";
  const actSet = new Set(x.act.map(c=>c.dom)), stopped = eng.filter(c=>!actSet.has(c.dom));
  const INSIDE = [
    // 12-07: the reason our check gave, so "not an MSP" and "unclear" say what actually happened
    {k:"xvendor", l:"Sells to MSPs (a vendor, not a customer)", sub:"Software, security or tool companies that sell to MSPs. Blocked automatically (known vendor list, or our second-opinion check read their website)."},
    {k:"xpublic", l:"University or government", sub:"Not ICP: the MSPs we sell to serve small and mid-sized businesses. Blocked automatically."},
    {k:"xent", l:"IT services for enterprise or government only", sub:"Not ICP: no small or mid-sized business clients. Decided automatically by our second-opinion check from their website."},
    {k:"xnotit", l:"Not an IT services company", sub:"Decided automatically by our second-opinion check from their website (law firm, carrier, healthcare and so on)."},
    {k:"xnon", l:"Our check: not an MSP", sub:"The MSP scrubber said it isn't an MSP (end-buyer, vendor, ISP). Most are JF directory-page visitors, which post to our engine whatever the product scored."},
    {k:"xcannot", l:"Couldn't tell what the company does", sub:"Placeholder or empty website, and a web search found nothing clear. Not sent to reps; checked again automatically on their next visit."},
    {k:"xheld", l:"MSP answer with no evidence (before Dec 7)", sub:"The stored answer said MSP but had never been checked. Since Dec 7 these get an automatic second opinion from the company's website instead of stopping."},
    {k:"xerr", l:"Our check failed (timeout)", sub:"The scrubber timed out. Since Dec 7 a failed check gets the automatic second opinion instead of stopping."},
    {k:"xunclear", l:"Our check couldn't decide", sub:"Since Dec 7 these get the automatic second opinion instead of stopping."},
    {k:"xflag", l:"Flagged not MSP in HubSpot after the hit", sub:"Someone marked the company not MSP later (HubSpot flags as of this morning)."},
    {k:"xperm", l:"Permanently excluded in HubSpot", sub:"Never contact."},
    {k:"xclient", l:"Already a client", sub:"Closed-won before the hit."},
    {k:"xdq", l:"DQ'd deal", sub:"Disqualified before the hit."},
    {k:"xcstdeal", l:"Open CST deal", sub:"CST's to work, not JF's."},
    {k:"xcst", l:"On CST's business line", sub:"HubSpot puts the company on the CST business line, so it isn't in JF's queue."},
    {k:"xself", l:"Booked a call themselves on the visit", sub:"Booked in the 3 days before the hit reached us, or within 2 hours after with no rep touch first: an inbound booking, not an RTB lead."},
    {k:"xunchk", l:"HubSpot stage not checked yet", sub:"The hourly update hasn't looked the company up yet."},
  ].map(r=>({...r, L:stopped.filter(c=>exWhy(c)===r.k)}));
  const exLabel = c => { const k = exWhy(c), r = INSIDE.find(r=>r.k===k); return r ? h(r.l) : "Not routed"; };
  const exRows = [
    {div:(cstOnly ? "Before reaching us" : "Before our engine")+" · "+missed.length+" of the "+y.msp.length+" MSPs never reached us"},
    ...BEFORE.filter(r=>r.L.length).map(r=>({k:r.k, l:r.l, n:r.L.length, of:y.msp.length, list:r.L, src:true, max:Math.max(1, y.msp.length), cls:"sub leak", sub:r.sub+srcOf(r.L), warn:r.warn})),
    y.late.length ? {k:"xlate", l:"Missed, then re-sent later ("+resentOn(y.late, "late")+")", n:y.late.length, of:y.msp.length, list:y.late, src:true, max:Math.max(1, y.msp.length), cls:"sub info",
      sub:"Missed at the time (pre-Nov 24 bridge bugs), then re-sent from the product's hit. Not counted as reached on time; inside our engine they count on their original hit day."} : null,
    !missed.length && !y.late.length ? {k:"xnone0", l:"None: every MSP reached us", n:0, noList:true, cls:"sub info", max:1} : null,
    {div:"Inside our engine · "+stopped.length+" of the "+eng.length+" companies received weren't handed to a rep"},
    ...INSIDE.filter(r=>r.L.length).map(r=>({k:r.k, l:r.l, n:r.L.length, of:eng.length, list:r.L, max:Math.max(1, eng.length), cls:"sub", sub:r.sub})),
    !stopped.length ? {k:"xin0", l:"None: every company received was routed", n:0, noList:true, cls:"sub info", max:1} : null,
    {div:"Spot check · the product scored MSP, our side said otherwise"},
    disagree.length ? {k:"xdis", l:"Product: MSP · our side: not an MSP, unclear or not classified", n:disagree.length, of:eng.length, list:disagree, max:Math.max(1, eng.length), cls:"sub", warn:true,
      sub:"These should all be MSPs. Open each website to check: if it is an MSP, our scrubber or the HubSpot flag is wrong. Excluded and client MSPs are left out (removed for other reasons, which is fine)."}
      : {k:"xdis0", l:"None: our side agreed with every MSP the product scored", n:0, noList:true, cls:"sub info", max:1},
  ].filter(Boolean);
  // by source: where each feed falls off before our engine
  const srcKeys = Object.keys(bySrc).sort();
  const srcRow = (label, L) => { const M = L.filter(c=>c.msp), ld = M.filter(c=>c.branch==="lead"), ne = M.filter(c=>c.branch==="noemail"), em = M.filter(c=>c.branch==="email"), r = M.filter(c=>c.reached);
    return '<tr><th scope="row">'+label+'</th><td>'+L.length+'</td><td>'+L.filter(c=>c.seen).length+'</td><td>'+M.length+'</td>'+
      '<td class="'+(ld.length?"leak":"")+'">'+ld.length+'</td><td class="'+(ne.length?"leak":"")+'">'+ne.length+'</td><td>'+em.length+'</td>'+
      '<td>'+r.length+' <small>'+pct(r.length, M.length)+'</small></td></tr>'; };
  const srcRows = srcKeys.map(k=>srcRow(h(srcName(k)), y.all.filter(c=>c.srcs.has(k)))).join("") +
    (srcKeys.length > 1 ? srcRow("All sources", y.all) : "");
  // per-bucket table: where the leaks are
  const rows = BUCKETS.map(b=>{
    const L = x.msp.filter(c=>!c.selfBook && ((c.stage||"")===b.k || (b.k==="" && c.stage==="error"))); if(!L.length) return "";
    const handed = L.filter(c=>c.handed).length, worked = L.filter(c=>c.touchMs), due = L.filter(c=>c.dueYet), fast = L.filter(c=>c.fast).length;
    const m = median(worked.map(c=>c.biz)), bk = NO_BOOK.has(b.k) ? null : L.filter(c=>c.booked).length;
    const out = b.how==="out";
    return '<tr><th scope="row" title="'+h(b.tip)+'">'+h(b.label)+'<small>'+(b.how==="dm"?"DM at the hit":b.how==="tvl"?"after TVL":"not routed")+'</small></th>'+
      '<td>'+L.length+'</td><td>'+(out?"–":handed+(handed<L.length?' <small class="warn">'+(L.length-handed)+' waiting</small>':""))+'</td>'+
      '<td>'+(out?"–":worked.length+' <small>'+pct(worked.length, L.length)+'</small>')+'</td>'+
      '<td>'+(out?"–":due.length?fast+' <small>'+pct(fast, due.length)+'</small>':"–")+'</td>'+
      '<td>'+(out?"–":m==null?"–":fmtBiz(m))+'</td><td>'+(bk==null?"–":bk+' <small>'+pct(bk, L.length)+'</small>')+'</td></tr>';
  }).join("") + (x.self.length ? '<tr><th scope="row" title="The visit was the booking itself: they booked in the 3 days before the hit reached us, or within 2 hours after with no rep touch first. Inbound, not an RTB lead.">Booked a call themselves on the visit<small>inbound, not routed</small></th><td>'+x.self.length+'</td><td>–</td><td>–</td><td>–</td><td>–</td><td>–</td></tr>' : "");
  // who did the first touch
  const who = {}; x.worked.forEach(c=>{ const k = c.tby || "Unknown owner"; (who[k] = who[k] || []).push(c); });
  const whoRows = Object.keys(who).sort((a,b)=>who[b].length-who[a].length).map(k=>{ const L = who[k];
    return '<tr><th scope="row">'+h(k)+'</th><td>'+L.length+'</td><td>'+L.filter(c=>c.fast).length+'</td><td>'+fmtBiz(median(L.map(c=>c.biz)))+'</td><td>'+
      ["call","email","meeting"].map(t=>{ const n = L.filter(c=>c.ttype===t).length; return n ? n+" "+t+(n>1?"s":"") : ""; }).filter(Boolean).join(", ")+'</td></tr>'; }).join("");
  // 12-07 (Vianney: "a lot of this stuff can be collapsed and then opened as people want to"): every section below the tiles
  // is a fold with a one-line answer on its header; only "Inside our engine" starts open. Open/closed is kept across re-renders.
  const sec = (k, title, line, html) => { const open = k in S.secOpen ? S.secOpen[k] : k === "engine";
    return '<details class="wf-sec" data-sec="'+k+'"'+(open ? " open" : "")+'><summary><span class="wf-sec-t">'+h(title)+'</span>'+(line ? '<span class="wf-sec-s">'+line+'</span>' : "")+'</summary><div class="wf-sec-b">'+html+'</div></details>'; };
  const exReal = exRows.filter(r=>r && !r.div && r.n);
  const exTop = exReal.slice().sort((a,b)=>b.n-a.n).slice(0, 3).map(r=>h(r.l)+" ("+r.n+")").join(" · ");
  const whoTop = Object.keys(who).sort((a,b)=>who[b].length-who[a].length).slice(0, 3).map(k=>h(k)+" "+who[k].length).join(" · ");
  const pageHtml = pageTablesHtml(p, y);
  /* ---------- 12-08 (Vianney: "inside our engine or excluded and why ... that's kind of not easy to see. Maybe a pie chart";
     "who worked them? How do we know who worked them?"): the engine is one column per step, the exclusions a donut of five
     plain families (each opens its reasons), and each rep gets a card with their own leads ---------- */
  const SHORT = {recv:"Received by the engine", msp:"Workable MSPs", act:"Routable to a rep", handed:"Handed to a rep", worked:"Worked by a rep", fast:"Worked within 1 business day", booked:"Booked a call"};
  const OFT = {msp:"received", act:"workable", handed:"routable", worked:"routable", fast:"due", booked:"bookable"};
  const funSteps = steps.filter(s=>!s.div), fmax = Math.max(1, ...funSteps.map(s=>s.n||0));
  let big = null;   // the step that keeps the smallest share of the one before it (fast and booked have their own base)
  funSteps.forEach((s, i)=>{ if(!i || !s.of || s.k==="fast" || s.k==="booked") return; const r = s.n/s.of; if(!big || r < big.r) big = {s, r, lost:s.of-s.n}; });
  const fsel = funSteps.find(s=>s.k===S.open);
  const funHtml = (big && big.r < .6 ? '<p class="wf-callout"><b>Biggest drop: '+h(SHORT[big.s.k].toLowerCase())+'.</b> '+big.lost+' of '+big.s.of+' '+h(OFT[big.s.k])+' MSPs '+
      (big.s.k==="worked" ? "have no call, email or meeting from a rep yet." : big.s.k==="handed" ? "haven't been handed to a rep yet." : "stop at this step.")+'</p>' : '')+
    '<div class="wf-card wf-funcard"><div class="wf-fun">'+funSteps.map(s=>{
      const hp = Math.max(1.5, 100*(s.n||0)/fmax);
      return '<button type="button" class="wf-fcol'+(big && big.s===s && big.r < .6 ? " big" : "")+'" data-step="'+s.k+'" aria-expanded="'+(S.open===s.k)+'" title="'+h(s.l+(s.sub ? ". "+s.sub : ""))+'">'+
        '<span class="wf-fval">'+num(s.n)+'</span><span class="wf-fbar"><span style="height:'+hp.toFixed(1)+'%"></span></span>'+
        '<span class="wf-flab">'+h(SHORT[s.k]||s.l)+'</span><span class="wf-fpct">'+(s.of!=null ? pct(s.n, s.of)+" of "+h(OFT[s.k]||"") : "all companies")+'</span></button>'; }).join("")+'</div>'+
    (fsel ? '<div class="wf-fsel"><b>'+h(fsel.l)+'</b>'+(fsel.sub ? '<small class="'+(fsel.warn ? "warn" : "")+'">'+h(fsel.sub)+'</small>' : "")+'</div>'+listHtml(fsel.list, fsel.k, fsel, fsel.why || exLabel)
      : '<p class="wf-fhint">Click a column to see its companies, then switch between Included and Not included.</p>')+'</div>';
  // Excluded: five families, fixed colours, each opening its named reasons
  const FAM = [
    {k:"fnot",  l:"Not an MSP we sell to", keys:["xvendor","xpublic","xent","xnotit","xnon"], c:"var(--c-msp)"},
    {k:"fchk",  l:"Couldn't be checked", keys:["xcannot","xheld","xerr","xunclear"], c:"var(--c-reach)"},
    {k:"fhs",   l:"Excluded in HubSpot", keys:["xflag","xperm"], c:"var(--c-work)"},
    {k:"fown",  l:"Client, DQ'd, CST's or booked themselves", keys:["xclient","xdq","xcstdeal","xcst","xself"], c:"var(--c-fast)"},
    {k:"fwait", l:"HubSpot stage not checked yet", keys:["xunchk"], c:"var(--fill-soft)"},
  ].map(f=>{ const R = INSIDE.filter(r=>f.keys.includes(r.k) && r.L.length); return {...f, R, n:R.reduce((a, r)=>a + r.L.length, 0)}; });
  if(S.fam && !FAM.some(f=>f.k===S.fam && f.n)) S.fam = null;
  const famOn = FAM.filter(f=>f.n), famTot = famOn.reduce((a, f)=>a + f.n, 0);
  const donut = () => { const R = 62, C = 2*Math.PI*R; let off = 0;
    const segs = famOn.map(f=>{ const len = C*f.n/famTot, gap = famOn.length > 1 ? Math.min(2.5, len/3) : 0;
      const el = '<circle class="wf-dseg'+(S.fam===f.k ? " on" : "")+'" data-fam="'+f.k+'" r="'+R+'" cx="80" cy="80" fill="none" stroke="'+f.c+'" stroke-width="'+(S.fam===f.k ? 30 : 24)+'" stroke-dasharray="'+(len-gap).toFixed(2)+' '+(C-len+gap).toFixed(2)+'" stroke-dashoffset="'+(-off).toFixed(2)+'" transform="rotate(-90 80 80)"><title>'+h(f.l+": "+f.n+" ("+pct(f.n, famTot)+")")+'</title></circle>';
      off += len; return el; }).join("");
    return '<svg class="wf-donut" viewBox="0 0 160 160" role="img" aria-label="'+h(famOn.map(f=>f.l+" "+f.n).join(", "))+'">'+segs+
      '<text x="80" y="80" text-anchor="middle" class="wf-dn">'+famTot+'</text><text x="80" y="98" text-anchor="middle" class="wf-ds">not handed to a rep</text></svg>'; };
  const famSel = FAM.find(f=>f.k===S.fam);
  const exBefore = exRows.slice(0, exRows.findIndex(r=>r.div && /^Inside/.test(r.div)));
  const exSpot = exRows.slice(exRows.findIndex(r=>r.div && /^Spot check/.test(r.div)));
  const exHtml = '<div class="wf-card wf-excard">'+(famTot ? '<div class="wf-exgrid">'+donut()+
      '<div><p class="wf-exhead">'+famTot+' of the '+eng.length+' companies our engine received were not handed to a rep. Click a reason to see why.</p><div class="wf-famlist">'+
      FAM.map(f=>'<button type="button" class="wf-fam" data-fam="'+f.k+'" aria-expanded="'+(S.fam===f.k)+'"'+(f.n ? "" : " disabled")+'><i style="background:'+f.c+'"></i><span>'+h(f.l)+
        (f.n ? '<small>'+h(f.R.map(r=>r.l+" "+r.L.length).join(" · "))+'</small>' : "")+'</span><b>'+f.n+'</b><em>'+pct(f.n, famTot)+'</em></button>').join("")+'</div></div></div>'
      : '<p class="wf-fhint">Every company our engine received was handed to a rep.</p>')+
    (famSel ? '<ol class="wf-steps wf-famrows">'+famSel.R.map(r=>stepRow({k:r.k, l:r.l, n:r.L.length, of:eng.length, list:r.L, max:Math.max(1, famSel.n), cls:"sub", sub:r.sub})).join("")+'</ol>' : "")+'</div>'+
    '<h4 class="wf-h4">Before our engine, and the spot check</h4><div class="wf-card"><ol class="wf-steps">'+exBefore.concat(exSpot).map(s=>stepRow(s)).join("")+'</ol></div>';
  // Reps: the BDR Step 2 assigned each lead to (recorded since Dec 1), and how far each of their leads got
  const REP = {"186687854":"Brandon Cameron", "93657006":"Issa Hattar"};
  const REPST = [
    {l:"Worked within 1 business day", c:"var(--c-work)", f:c=>c.fast},
    {l:"Worked, later than 1 business day", c:"var(--c-msp)", f:c=>c.touchMs && !c.fast},
    {l:"Handed, not worked yet", c:"var(--c-reach)", f:c=>!c.touchMs && c.handed},
    {l:"Not handed yet (waiting for contacts)", c:"var(--fill-soft)", f:c=>!c.touchMs && !c.handed},
  ];
  const byRep = new Map(); x.act.forEach(c=>{ const k = REP[c.bdr] ? c.bdr : c.bdr ? "other" : "none"; (byRep.get(k) || byRep.set(k, []).get(k)).push(c); });
  const repKeys = [...Object.keys(REP).filter(k=>byRep.has(k)), ...["other","none"].filter(k=>byRep.has(k))];
  const repName = k => REP[k] || (k==="other" ? "Another owner" : "Rep not recorded");
  const repCard = k => { const L = byRep.get(k), W = L.filter(c=>c.touchMs), by = {}; W.forEach(c=>{ const n = c.tby || "Unknown"; by[n] = (by[n]||0) + 1; });
    const self = REP[k] ? (by[REP[k]] || 0) : null, else_ = self!=null ? W.length - self : 0;
    return '<button type="button" class="wf-rep" data-step="rep:'+k+'" aria-expanded="'+(S.open==="rep:"+k)+'">'+
      '<span class="wf-repn">'+h(repName(k))+'</span><span class="wf-reps">'+(k==="none" ? "Hits before Dec 1, when the assigned rep wasn't recorded yet" : L.length+" routable MSP"+(L.length===1 ? "" : "s")+" assigned")+'</span>'+
      '<span class="wf-repbig"><b>'+W.length+'</b> of '+L.length+' worked <small>'+pct(W.length, L.length)+'</small></span>'+
      '<span class="wf-stack" role="img" aria-label="'+h(REPST.map(s=>s.l+" "+L.filter(s.f).length).join(", "))+'">'+REPST.map(s=>{ const n = L.filter(s.f).length; return n ? '<span style="flex:'+n+';background:'+s.c+'" title="'+h(s.l+": "+n)+'"></span>' : ""; }).join("")+'</span>'+
      '<span class="wf-repk">'+REPST.map(s=>{ const n = L.filter(s.f).length; return n ? '<span><i style="background:'+s.c+'"></i>'+h(s.l)+' <b>'+n+'</b></span>' : ""; }).join("")+'</span>'+
      (else_ > 0 ? '<span class="wf-reps">'+else_+' first touched by someone else ('+h(Object.keys(by).filter(n=>n!==REP[k]).join(", "))+')</span>' : "")+'</button>'; };
  const repSel = S.open && S.open.startsWith("rep:") ? byRep.get(S.open.slice(4)) : null;
  const repHtml = '<p class="wf-lede">How we know: every hour we look in HubSpot for the first call, outgoing email or meeting logged after the hit, on the company or on anyone with an email at its domain (Nooks calls included). The rep is whoever owns that call, email or meeting. The assigned rep is the BDR our engine picked for the lead (recorded since Dec 1). Click a rep to see each of their leads.</p>'+
    (repKeys.length ? '<div class="wf-reps-grid">'+repKeys.map(repCard).join("")+'</div>'+(repSel ? '<div class="wf-card wf-panel">'+listHtml(repSel, "rep", {}, null)+'</div>' : "")
      : '<p class="wf-fhint">No routable MSPs in this period.</p>')+
    (whoRows ? '<h4 class="wf-h4">Who made the first touch</h4><div class="table-wrap"><table class="wf-tbl"><thead><tr><th>Rep</th><th>First touches</th><th>Within 1 business day</th><th>Median time</th><th>How</th></tr></thead><tbody>'+whoRows+'</tbody></table></div>' : "")+
    '<details class="wf-more"><summary>By where the company stood in HubSpot on the hit day</summary><div class="table-wrap"><table class="wf-tbl"><thead><tr><th>HubSpot on the hit day</th><th>MSPs</th><th>Handed to a rep</th><th>Worked</th><th>Within 1 business day</th><th>Median to first touch</th><th>Booked</th></tr></thead><tbody>'+rows+'</tbody></table></div></details>';
  const repLine = repKeys.filter(k=>REP[k]).map(k=>{ const L = byRep.get(k); return h(REP[k].split(" ")[0])+": "+L.filter(c=>c.touchMs).length+" of "+L.length+" worked"; }).join(" · ");
  const famLine = famOn.slice().sort((a, b)=>b.n-a.n).slice(0, 3).map(f=>h(f.l)+" "+f.n).join(" · ");
  body.innerHTML =
    '<div class="wf-tiles">'+tiles.map(t=>'<div class="wf-tile"><div class="wf-tn '+(t.tone||"")+'">'+h(t.n)+'</div><div class="wf-tl">'+h(t.l)+'</div><div class="wf-ts">'+h(t.s)+'</div></div>').join("")+'</div>'+
    (true ? (p.end < FIX_DAY ? '<div class="wf-mark before"><b>Before the Nov 24 fixes.</b> Repeat visitors, company-only hits and direct bridge posts were not reaching our engine in this period.</div>'
      : '<div class="wf-mark"><b>'+(p.start <= FIX_DAY ? "Fixes went live Nov 24, in this period." : "After the Nov 24 fixes.")+'</b> Repeat visitors, company-only MSP hits and bridge posts now reach our engine; emails count as touches.</div>') : '')+
    // 12-07 (Vianney: make it clear for the CEO what happened): the MSP check clean-up, shown on every period it changed
    (p.end >= DEC7_FROM ? '<details class="wf-mark wf-note"><summary><b>Dec 7: MSP check cleaned up.</b> Every company the old check stopped was re-checked; 8 missed MSPs were re-sent.</summary><p>'+h(DEC7_NOTE)+'</p></details>' : '')+
    // 12-07: worked count corrected (calls logged only on a contact whose company is a duplicate record were missed); re-checked from Oct 1
    (p.end >= "2026-10-01" ? '<details class="wf-mark wf-note"><summary><b>Dec 7: worked count corrected.</b> Calls logged on a contact, not on the company, now count.</summary><p>Reps call through Nooks, which logs the call on the contact. When that contact sat on a second (duplicate) HubSpot company record for the same business, the old check never saw the call, so the lead showed as not worked. A rep touch now counts if it is on the company or on anyone with an email at the company&#39;s domain. Every untouched hit from Oct 1 was re-checked on Dec 7.</p></details>' : '')+
    sec("flow", "From the website to our engine", y.reached.length+" of "+y.msp.length+" MSPs reached our engine", flowHtml+knowHtml)+
    sec("engine", "Inside our engine: handed, worked, booked", x.worked.length+" of "+x.act.length+" routable MSPs worked · "+x.booked.length+" booked", funHtml)+
    sec("excluded", "Excluded, and why", famTot ? famLine : "nothing excluded", exHtml)+
    sec("reps", "Who is working the leads", repLine || (whoTop ? "first touches: "+whoTop : "no rep touches yet"), repHtml)+
    (pageHtml ? sec("pages", "By landing page", "visitors, companies identified and MSPs per page group", pageHtml.replace(/^<h3 class="wf-h3">[^<]*<\/h3>/, "")) : "")+
    (jf && (S.view==="week" || S.view==="month" || S.view==="quarter") ? sec("trend", "Trend: is the drop-off shrinking?", "", trendHtml()) : '')+
    sec("source", "By source: where each feed drops off before our engine", "", 
    '<div class="table-wrap"><table class="wf-tbl"><thead><tr><th>Source</th><th>Companies identified</th><th>Visited before</th><th>Scored MSP</th><th>MSP: already a lead</th><th>MSP: no contact email</th><th>MSP: with email</th><th>MSPs that reached us</th></tr></thead><tbody>'+
      (srcRows || '<tr><td colspan="8">No identified companies in this period.</td></tr>')+'</tbody></table></div>')+
    sec("how", "How this is counted", "", '<p class="wf-foot">'+(jf ? 'Trend: one point per '+UNIT()+' (* = still in progress). Each rate is % of the step before it, so the latest points read low until they mature: worked needs a business day, booked up to 90 days. ' : '')+'Before our engine: every company the product team identified on '+(S.site==="all" ? "the JF site, plus the MSPs identified on the CST site," : S.site==="jf" ? "the JF site" : "the CST site")+' in the period (their hits database, copied daily at 7:30). '+
    'A company counts once per period; a company seen by two feeds counts under each source in the source table. '+
    '"Already a lead" = the company was in the product leads table before its first hit in the period: the bridge workflow (n8n tchdb48F6TpJ4081) did not forward it until Nov 24, so repeat visitors were lost. '+
    '"No contact email" = until Nov 24 the bridge sent it to Clay only, and it reached us only if Clay sent it back. '+
    'Since Nov 24 both go straight to our engine, and Step 1 reads the bridge posts it used to drop. '+
    'Reached = our engine logged the company from the day before to 3 days after the hit, on any RTB stream (JF or CST cross-seed). '+
    (true ? 'Inside our engine: '+'Cohort: companies hit in the period, followed to today, one line per company (its first hit in the period decides the stage). ' : '')+
    'Worked = the first call (any attempt), outgoing email or meeting logged in HubSpot after the hit, by anyone, on the company or on anyone with an email at its domain (since Dec 7: calls logged only on a contact who sits on a duplicate company record used to be missed). Times are business time: 9am to 6pm Toronto, Monday to Friday (1 day = 9 hours). '+
    'Owned deals (missed, stalled, re-engage, live) are DMed to the rep at the hit; everything else is handed over only after TVL. '+
    'Booked = a new call booked after the hit reached us. A company that booked in the 3 days before, or within 2 hours after with no rep touch first, booked on the visit itself: it counts as inbound, not as an RTB lead or an RTB booking. '+
    'HubSpot flags are read as they are today (daily 7:40): MSPs later flagged not-MSP or permanently excluded leave the MSP count, companies HubSpot puts on the CST business line are not routable here, and "in the fishing queue" uses the JF RTB Fishing Queue rules (To Do, RTB active, standard or high intent). '+
    'CST cross-seeds = MSPs seen on cloudsecuretech.com pages; our engine (Step 1 + Step 2) routes them exactly like JF-site hits, so "All" counts both. '+
    '"Re-sent" = an MSP hit missed at the time and re-sent to our engine later (Dec 3: 148 November MSPs lost to the pre-Nov 24 bridge bugs). It counts on its original hit day, is not counted as reached on time, and its worked and booked clocks start at the re-send. '+
    (jf ? 'By landing page (12-04): visitors = people who started a visit on a page in that group (Google Analytics landing page, US + Canada; "Bots out" is the same with likely bots left out, "All visitors" any country). The base for identified per visitor is US + Canada before the bot filter: the bot filter also drops people whose company network runs through a cloud proxy, the very visitors the product can name a company for. Someone who lands on two pages of the same group in the period counts twice, so the rows add up to more than the unique total at the top, and blog / careers / jobs visitors show here even though the top total leaves them out. '+
      'Companies = every company the product identified, under the page group of the first page it hit in the period. Identified per visitor = companies / US + Canada visitors (a rough ratio: one company can be several people). MSP share = MSPs the product scored / companies. '+
      (S.site==="all" ? 'CST site (cross-seeds) lists only the MSPs identified on cloudsecuretech.com pages (its non-MSPs are CST prospects), so its MSP share is 100% by definition and it has no JF visitors. ' : '')+
      'Only jumpfactor.net pages count as the JF site (12-04): hits the product logs on other websites are left out, and cloudsecuretech.com pages count as CST. Page groups and their rules live in Supabase rtb_page_groups. ' :
     'By landing page (12-07): visitors = people who started a visit on a cloudsecuretech.com page in that group (Google Analytics of the CST site, property 370771781; US + Canada, "Bots out" with the same bot rule as JF, "All visitors" any country). Companies = every company the product identified on the CST site, under the CST page group of the first page it hit in the period (rules in Supabase rtb_page_groups, site = cst). Key pages are the ones MSPs use: home, get listed, MSP profiles, leader pages, vendor pages and city pages; client landers (/lp/) are lead magnets run for CST clients, so their visitors are mostly small businesses. MSPs = companies the product scored MSP: these are the cross-seeds our engine routes to JF. ')+
    'Data from Aug 17, updated every hour from 8am to 8pm ET.</p>');
}
// 12-07: the company domain opens its website in a new tab, for spot checks
const site = d => d && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d) ? '<a class="wf-site" href="https://'+h(d)+'" target="_blank" rel="noopener noreferrer"><b>'+h(d)+'</b></a>' : '<b>'+h(d||"")+'</b>';
function listSrcHtml(list){
  if(!list || !list.length) return '<div class="wf-list"><p class="wf-none">None</p></div>';
  const L = list.slice().sort((a,b)=>a.first<b.first?1:a.first>b.first?-1:a.dom<b.dom?-1:1), CAP = 400;
  const yes = (v, bad) => v ? (bad ? '<span class="warn">Yes</span>' : "Yes") : "–";
  return '<div class="wf-list"><table class="wf-tbl small"><thead><tr><th>Company</th><th>First hit</th><th>Sources</th><th>MSP</th><th>Visited before</th><th>Already a lead</th><th>Contact email</th><th>Reached us</th></tr></thead><tbody>'+
    L.slice(0, CAP).map(c=>'<tr><td>'+site(c.dom)+'</td><td>'+lbl(c.first)+(c.days>1?' <small>+'+(c.days-1)+' days</small>':'')+'</td><td>'+h([...c.srcs].map(s=>s.replace(/^SRC-/,"")).join(", ")||"–")+'</td>'+
      '<td>'+(c.msp?"Yes":"–")+'</td><td>'+yes(c.seen)+'</td><td>'+yes(c.lead && c.msp, true)+'</td><td>'+yes(c.email)+'</td>'+
      '<td>'+(c.reached?"Yes":c.late?'<span class="tag-resent">Re-sent '+lbl(c.late)+'</span>':(c.msp?'<span class="warn">No: '+h(c.why||"no reason recorded")+'</span>':"not sent (not MSP)"))+'</td></tr>').join("")+
    '</tbody></table>'+(L.length > CAP ? '<p class="wf-none">Showing the latest '+CAP+' of '+L.length.toLocaleString("en-US")+'.</p>' : '')+'</div>';
}
// 12-07 (Vianney: "this doesn't fit in the thing" / "toggle included/excluded ... see why some were excluded" / "someone who
// doesn't know how this works technically can go in here and understand exactly what is going on"): three plain-English
// columns that fit the card (fixed layout, text wraps), and on steps that drop companies an Included / Not included toggle
// with the reason for each company that dropped out.
const cap = t => t ? t.charAt(0).toUpperCase()+t.slice(1) : t;
const handedTxt = c => c.selfBook ? "Booked a call themselves on the visit" : c.otherLine ? "CST company: CST's to work" : c.how==="dm" ? "Sent straight to the rep (DM at the hit)"
  : c.how==="tvl" ? (c.tvl ? "Contacts verified (TVL) "+lbl(c.tvl)+", handed to the rep"
    : (c.tvlState==="queue" || c.tvlState==="noco" || c.tvlState==="unk" || c.tvlState==="stamp" ? '<span class="warn">'+h(cap(TVL_STATE[c.tvlState]))+'</span>' : h(cap(TVL_STATE[c.tvlState]||"Waiting for contacts"))))
  : "Not routed";
const touchTxt = c => c.touchMs ? h(c.ttype.charAt(0).toUpperCase()+c.ttype.slice(1))+" by "+h(c.tby||"?")+'<small class="blk">'+fmtBiz(c.biz)+" after the hit</small>"
  : (c.cls==="msp" && c.how!=="out" ? '<span class="warn">None yet</span>'+(c.bizOpen!=null ? '<small class="blk">'+fmtBiz(c.bizOpen)+" open</small>" : "") : "–");
// 12-08: the name opens the HubSpot company (portal 1905790) when we know its id; the small ↗ opens the website
const hsCo = c => c.cid && /^\d+$/.test(c.cid) ? '<a class="wf-site" href="https://app.hubspot.com/contacts/1905790/record/0-2/'+c.cid+'" target="_blank" rel="noopener noreferrer" title="Open in HubSpot"><b>'+h(c.dom)+'</b></a> <a class="wf-web" href="https://'+h(c.dom)+'" target="_blank" rel="noopener noreferrer" title="Open the website">↗</a>' : site(c.dom);
const coCell = c => hsCo(c)+'<small class="blk">Hit '+lbl(c.first)+(c.prod==="msp" ? " · product: MSP" : c.prod==="non" ? " · product: not MSP" : "")+'</small>'+
  (c.resent ? '<span class="tag-resent" title="Missed at the time, re-sent to our engine on '+lbl(c.resent)+'. The rep clock starts at the re-send.">re-sent '+lbl(c.resent)+'</span>' : "");
function listHtml(list, k, st, why){
  st = st || {};
  const out = st.base ? (()=>{ const inS = new Set(list.map(c=>c.dom)); return st.base.filter(c=>!inS.has(c.dom)); })() : null;
  const side = out && S.side==="out" ? "out" : "in";
  const tog = out ? '<div class="wf-side" role="group" aria-label="Show companies">'+
    '<button type="button" data-side="in" aria-pressed="'+(side==="in")+'">Included <b>'+list.length+'</b></button>'+
    '<button type="button" data-side="out" aria-pressed="'+(side==="out")+'"'+(out.length ? "" : " disabled")+'>Not included <b>'+out.length+'</b></button></div>'+
    '<p class="wf-sidetxt">'+h(side==="in" ? (st.inTxt||"") : (st.outTxt||""))+'</p>' : "";
  const L0 = side==="out" ? out : list;
  if(!L0.length) return '<div class="wf-list">'+tog+'<p class="wf-none">None</p></div>';
  const cg = (a)=>'<colgroup>'+a.map(w=>'<col style="width:'+w+'%">').join("")+'</colgroup>';
  if(side==="out"){
    // group by reason, biggest first, with a one-line count per reason on top
    const R = new Map(); L0.forEach(c=>{ const r = why(c); (R.get(r) || R.set(r, []).get(r)).push(c); });
    const G = [...R.entries()].sort((a,b)=>b[1].length-a[1].length);
    return '<div class="wf-list">'+tog+'<p class="wf-why">'+G.map(([r, A])=>'<span><b>'+A.length+'</b> '+r+'</span>').join("")+'</p>'+
      '<table class="wf-tbl small fit">'+cg([34, 66])+'<thead><tr><th>Company</th><th>Why it isn\'t in this step</th></tr></thead><tbody>'+
      G.map(([r, A])=>A.sort((a,b)=>a.first<b.first?1:-1).map(c=>'<tr><td>'+coCell(c)+'</td><td>'+r+(c.sr ? '<small class="blk">“'+h(c.sr)+'”</small>' : "")+'</td></tr>').join("")).join("")+
      '</tbody></table></div>';
  }
  const L = L0.slice().sort((a,b)=>a.first<b.first?1:-1), bk = k==="booked";
  return '<div class="wf-list">'+tog+'<table class="wf-tbl small fit">'+cg(bk ? [30, 34, 24, 12] : [32, 40, 28])+'<thead><tr><th>Company</th><th>Where it stands</th><th>First rep touch</th>'+(bk?"<th>Booked</th>":"")+'</tr></thead><tbody>'+
    L.map(c=>{ const b = BK[c.stage||""] || BK[""];
      const where = c.cls!=="msp" ? (why ? why(c) : "Not an MSP we work")+(c.sr ? '<small class="blk">“'+h(c.sr)+'”</small>' : "")
        : handedTxt(c)+'<small class="blk">HubSpot on the hit day: '+h(b.label)+'</small>';
      return '<tr><td>'+coCell(c)+'</td><td>'+where+'</td><td>'+touchTxt(c)+'</td>'+(bk?'<td>'+(c.booked?"Yes":"–")+'</td>':"")+'</tr>'; }).join("")+'</tbody></table></div>';
}

/* ---------- load + events ---------- */
async function load(){
  S.err = ""; render();
  try{
    const r = await fetch(API+"/rtb?since="+FROM, {headers:{Authorization:"Bearer "+token()}, cache:"no-store"});
    const j = await r.json().catch(()=>({}));
    if(!r.ok || j.ok===false) throw new Error(j.error || "Request failed ("+r.status+")");
    const ga = {d:[], agg:new Map()};
    (j.ga||[]).forEach(([g, start, grp, s, u])=>{ if(g==="d") ga.d.push({start, grp, s, u}); else ga.agg.set(g+"|"+start+"|"+grp, {s, u}); });
    const hits = (j.hits||[]).map(([d, dom, seg, cst, cls, stage, routed, at, touch, ttype, tby, ck, sr, bdr, cid])=>({d, dom, seg, cst, cls, stage, routed, at, touch, ttype, tby, ck:ck||"", sr:sr||"", bdr:bdr?String(bdr):"", cid:cid?String(cid):""}));
    const down = new Map(); (j.down||[]).forEach(([d, dom, k])=>{ const x = down.get(dom) || {t:[], c:[]}; x[k].push(d); down.set(dom, x); });
    // books: [day, domain, booked_at] (booked_at since 11-25; older payloads fall back to noon that day)
    const books = new Map(); (j.books||[]).forEach(([d, dom, at])=>{ (books.get(dom) || books.set(dom, []).get(dom)).push({d, t:Date.parse(at || (d+"T12:00:00-05:00"))}); });
    const src = (j.src||[]).map(([d, site, dom, s, f, pg])=>({d, site, dom, srcs:String(s||"").split(",").filter(Boolean), f:+f||0, pg:+pg||99}));
    // 12-04: landing-page groups + GA visitors per group for the stored weeks / months
    // 12-07: 7th element = site (jf | cst): the CST view has its own page groups (ids 201-212, rules on the cloudsecuretech.com path)
    const PG = (j.pg||[]).map(([id, ord, name, re, rel, note, site])=>{ let rx = null; try{ rx = re ? new RegExp(re, "i") : null; }catch(e){}
      return {id:+id, ord:+ord, name, rel:!!rel, note:note||"", rx, site:site||"jf"}; }).sort((a,b)=>a.ord-b.ord);
    const gapg = new Map(); (j.ga_pg||[]).forEach(([g, start, grp, pg, s, u])=>{ const k = g+"|"+start+"|"+grp;
      (gapg.get(k) || gapg.set(k, new Map()).get(k)).set(+pg, {s:+s||0, u:+u||0}); });
    const flags = new Map((j.flags||[]).map(([dom, b])=>[dom, +b||0]));
    // 12-03: re-sent hits go back to their original hit day, tagged with the re-send day (only the hit inside the re-send
    // window; a real visit the same day stays where it is)
    // 12-07: a company can be re-sent more than once (Dec 3 bridge re-send, Dec 7 MSP-check re-send), so keep a list per domain
    const resend = new Map(); (j.resend||[]).forEach(([on, dom, orig, site, from, to, batch])=>{
      (resend.get(dom) || resend.set(dom, []).get(dom)).push({on, orig, site, batch, from:Date.parse(from), to:Date.parse(to)}); });
    hits.forEach(x=>{ const t = Date.parse(x.at), r = (resend.get(x.dom.replace(/^www\./, "")) || []).find(r=>x.d===r.on && t >= r.from && t <= r.to);
      if(r){ x.d = r.orig; x.resent = r.on; r.landed = true; } });
    hits.sort((a,b)=>a.d<b.d?-1:a.d>b.d?1:0);
    S.data = {ga, hits, down, books, src, flags, resend, PG, gapg};
    S.refreshedAt = j.refreshed_at || null;
  }catch(e){ S.err = e.message; }
  render(); fresh();
}
/* ---------- Refresh button (11-27): lb-auto /rtb-refresh re-runs the three feeds in n8n (~1-2 min), then we reload ---------- */
const etFmt = new Intl.DateTimeFormat("en-US", {timeZone:"America/Toronto", month:"short", day:"numeric", hour:"numeric", minute:"2-digit"});
function fresh(msg, err){
  const el = $("wfFresh"); if(!el) return;
  el.classList.toggle("err", !!err);
  el.textContent = msg || ("Data updates every hour, 8am to 8pm ET"+(S.refreshedAt ? " · last refreshed "+etFmt.format(new Date(S.refreshedAt))+" ET" : "")+". Refresh pulls the latest now.");
}
async function rtbRefresh(){
  const btn = $("wfRefresh"); btn.disabled = true; btn.textContent = "Refreshing…";
  const H = {Authorization:"Bearer "+token()};
  const done = ()=>{ btn.disabled = false; btn.textContent = "Refresh"; };
  try{
    const r = await fetch(API+"/rtb-refresh", {method:"POST", headers:H});
    const j = await r.json().catch(()=>({}));
    if(!r.ok || j.ok===false) throw new Error(j.error || "Could not start the refresh ("+r.status+")");
    fresh("Pulling the latest RTB data. This takes about a minute…");
    const started = Date.parse(j.requested_at) || Date.now();
    for(let i=0; i<30; i++){                     // poll every 8s, give up after 4 minutes
      await new Promise(res=>setTimeout(res, 8000));
      const s = await fetch(API+"/rtb-status", {headers:H, cache:"no-store"}).then(x=>x.json()).catch(()=>({}));
      if(s.refreshed_at && Date.parse(s.refreshed_at) >= started){ await load(); done(); return; }
    }
    fresh("The refresh is taking longer than usual. Reload the page in a few minutes.", true);
  }catch(e){ fresh(e.message, true); }
  done();
}
$("wfRefresh").addEventListener("click", rtbRefresh);
$("wfBody").addEventListener("mousemove", trendHover);
// charts are sized to their real width, so redraw when the RTB tab is opened (it may have rendered while hidden)
const rtbTab = document.getElementById("tab-rtb"); if(rtbTab) rtbTab.addEventListener("click", ()=>setTimeout(()=>{ if(S.data) render(); }, 0));
let rsz = null; window.addEventListener("resize", ()=>{ clearTimeout(rsz); rsz = setTimeout(()=>{ if(S.data && !$("wfSec").hidden) render(); }, 200); });
$("wfBody").addEventListener("toggle", e=>{ const d = e.target; if(d.matches && d.matches("details.wf-sec")) S.secOpen[d.dataset.sec] = d.open; }, true);
$("wfBody").addEventListener("mouseleave", ()=>trendHover({target:document.body}));
$("wfSite").addEventListener("click", e=>{ const b = e.target.closest("button[data-s]"); if(!b) return;
  S.site = b.dataset.s; S.open = null;
  $("wfSite").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed", String(x===b))); render(); });
$("wfView").addEventListener("click", e=>{ const b = e.target.closest("button[data-v]"); if(!b) return;
  S.view = b.dataset.v; S.idx = 0; S.open = null;
  $("wfView").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed", String(x===b)));
  // Custom: show the date pickers, defaulting to the last 30 days
  const cf = $("wfCustom"); cf.hidden = S.view!=="custom";
  if(S.view==="custom" && !S.custom){ const t = torNow(); S.custom = {from:add(t,-29) < FROM ? FROM : add(t,-29), to:t}; }
  if(S.view==="custom"){ $("wfFrom").value = S.custom.from; $("wfTo").value = S.custom.to; $("wfFrom").max = $("wfTo").max = torNow(); }
  render(); });
$("wfCustom").addEventListener("submit", e=>{ e.preventDefault();
  let f = $("wfFrom").value, t = $("wfTo").value; if(!f || !t) return;
  if(f > t){ const z = f; f = t; t = z; }
  S.custom = {from:f, to:t}; S.idx = 0; S.open = null; render(); });
$("wfPrev").addEventListener("click", ()=>{ S.idx++; S.open = null; render(); });
$("wfNext").addEventListener("click", ()=>{ S.idx--; S.open = null; render(); });
$("wfBody").addEventListener("click", e=>{
  const sd = e.target.closest("button[data-side]"); if(sd){ if(!sd.disabled){ S.side = sd.dataset.side; render(); } return; }
  const fm = e.target.closest("[data-fam]"); if(fm){ S.fam = S.fam===fm.dataset.fam ? null : fm.dataset.fam; S.open = null; render(); return; }
  const b = e.target.closest("[data-step]"); if(!b || b.disabled) return;
  S.open = S.open===b.dataset.step ? null : b.dataset.step; S.side = "in"; render(); });
// last week is the default view: this week is usually too fresh to read
S.idx = 1;
load();
})();
