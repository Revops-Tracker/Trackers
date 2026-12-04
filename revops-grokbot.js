/* Grok Bot tab (RevOps L10): quick-check progress of everything Grok Bot is running.
   Sections: Live fishing queues (the four HubSpot-list queues, always shown) / Currently being worked / Backlogs (tagged with the
   queue they are left over from) / Cold leads (used when Claude credits are out).
   All numbers are self-reported by the bots to the Supabase edge function grokbot-progress (POST /bot/report).
   This page only reads (GET /list) and can hide a job (POST /archive). Nothing here reads or writes HubSpot.
   Same jf_token as the rest of the page. Contract: docs/grokbot-progress-api.md */
(function(){
"use strict";
const API = ((window.JF_CONFIG||{}).API_BASE||"").replace(/\/jf-sso$/, "/grokbot-progress");
const PORTAL = "1905790";
const $ = id => document.getElementById(id);
const h = s => String(s??"").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const token = () => { try{ return localStorage.getItem("jf_token"); }catch(e){ return null; } };
const num = n => Number(n||0).toLocaleString("en-US");
const S = { jobs:[], events:[], lists:{}, skew:0, canArchive:true, team:"all", loaded:false, error:"", fetchedAt:0, busy:false };

/* The four live fishing queues. Each is a HubSpot list; a job reports queue:<key> to attach to one. */
const QUEUES = [
  { key:"jf-cst-directory", name:"JF CST directory",   list:20546, team:"both" },
  { key:"cst-rtb-leads",    name:"CST RTB leads",      list:20301, team:"cst"  },
  { key:"jf-rtb-hits",      name:"JF RTB hits",        list:20129, team:"jf"   },
  { key:"cst-tofu-bofu",    name:"CST TOFU/BOFU hits", list:20384, team:"cst"  },
];
const QBY = {}; QUEUES.forEach((q,i) => { q.i = i; QBY[q.key] = q; });
const listHref = q => "https://app.hubspot.com/contacts/" + PORTAL + "/objectLists/" + q.list + "/filters";

async function call(path, opts){
  opts = opts || {};
  const headers = Object.assign({ Authorization: "Bearer " + token() }, opts.headers || {});
  const r = await fetch(API + path, { method: opts.method || "GET", headers: headers, body: opts.body, cache: "no-store" });
  const j = await r.json().catch(()=>({}));
  if(r.status === 401) return null;
  if(!r.ok || j.ok === false) throw new Error(j.error || ("Request failed (" + r.status + ")"));
  return j;
}

const now = () => Date.now() + S.skew;
function ago(ms){
  const m = Math.max(0, Math.floor(ms/60000));
  if(m < 1) return "just now";
  if(m < 60) return m + "m ago";
  const hh = Math.floor(m/60);
  if(hh < 24) return hh + "h " + (m%60) + "m ago";
  return Math.floor(hh/24) + "d ago";
}
function dur(hours){
  if(!isFinite(hours) || hours < 0) return "";
  const m = Math.round(hours*60);
  if(m < 1) return "under a minute";
  if(m < 60) return m + " min";
  const hh = Math.floor(m/60);
  if(hh < 48) return hh + "h" + (m%60 ? " " + (m%60) + "m" : "");
  return Math.round(hh/24) + " days";
}
function fmtWhen(iso){
  const d = new Date(iso);
  if(isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", { month:"short", day:"numeric", hour:"numeric", minute:"2-digit", timeZone:"America/Toronto" });
}

const processed = j => (j.done||0) + (j.skipped||0) + (j.failed||0);
const isStalled = j => j.status === "running" && (now() - Date.parse(j.updated_at)) > (j.stale_after_min||30)*60000;
const needsAttn = j => j.status === "paused" || j.status === "blocked" || j.status === "error" || isStalled(j);
const shownStatus = j => isStalled(j) ? "stalled" : j.status;
const STATUS_LABEL = { running:"Running", paused:"Paused", blocked:"Blocked", error:"Error", stalled:"No recent update", done:"Done" };
const TEAM_LABEL = { jf:"JF", cst:"CST", other:"Other", both:"JF + CST" };
const rank = j => needsAttn(j) ? 0 : j.status === "running" ? 1 : j.status === "done" ? 3 : 2;
const byRank = (a,b) => rank(a) - rank(b) || Date.parse(b.updated_at) - Date.parse(a.updated_at);

/* One progress card. opts: {title, team, link:{href,label}, tag:{name,href}, footer:html, empty:true} */
function cardHtml(j, opts){
  opts = opts || {};
  if(!j){
    return '<article class="gb-job slot-empty"><div class="gb-top"><span class="gb-title">' + h(opts.title) + '</span>' +
      (opts.team ? '<span class="gb-chip team">' + h(TEAM_LABEL[opts.team] || opts.team) + '</span>' : '') +
      '<span class="gb-chip idle">Not reported yet</span></div>' +
      (opts.link ? '<div class="gb-sub"><a href="' + h(opts.link.href) + '" target="_blank" rel="noopener">' + h(opts.link.label) + ' ↗</a></div>' : '') +
      (opts.hs || '') + '<div class="gb-idle">Waiting for Grok Bot\'s first report on this queue.</div>' + (opts.footer || '') + '</article>';
  }
  const st = shownStatus(j), p = processed(j), total = j.total, hasTotal = total != null && total > 0;
  const pct = hasTotal ? Math.min(100, Math.round(p / total * 100)) : null;
  const w = n => hasTotal ? Math.min(100, (n / total) * 100).toFixed(2) : 0;
  const bar = hasTotal
    ? '<div class="gb-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + total + '" aria-valuenow="' + p + '" aria-label="' + h(opts.title || j.title) + '">' +
        '<span class="gb-seg done" style="width:' + w(j.done) + '%"></span><span class="gb-seg skip" style="width:' + w(j.skipped) + '%"></span><span class="gb-seg fail" style="width:' + w(j.failed) + '%"></span></div>'
    : '<div class="gb-bar indet" aria-hidden="true"></div>';
  const unit = "companies"; /* progress is counted company-wise, never contact-wise */
  let eta = "";
  if(hasTotal && j.status === "running" && p > 0 && p < total){
    const elapsedH = (now() - Date.parse(j.started_at)) / 3600e3;
    if(elapsedH >= 0.05){
      const rate = p / elapsedH;
      eta = '<span>~' + num(Math.round(rate)) + '/hr · about ' + dur((total - p) / rate) + ' left</span>';
    }
  }
  const nums = '<div class="gb-nums"><span class="pct">' + (pct == null ? num(p) : pct + "%") + '</span>' +
    (hasTotal ? '<span><b>' + num(j.done) + '</b> / ' + num(total) + ' ' + unit + '</span>' : '<span><b>' + num(j.done) + '</b> ' + unit + ' done</span>') +
    (j.skipped ? '<span class="skip">' + num(j.skipped) + ' skipped</span>' : '') +
    (j.failed ? '<span class="fail">' + num(j.failed) + ' failed</span>' : '') + '</div>';
  const age = now() - Date.parse(j.updated_at);
  const meta = '<div class="gb-meta">' +
    (j.current_item && j.status !== "done" ? '<span>Now: <span class="cur">' + h(j.current_item) + '</span></span>' : '') +
    (isStalled(j) ? '<span class="stale">No update for ' + ago(age).replace(" ago","") + ' (expected every ' + j.stale_after_min + ' min)</span>' : '<span>Updated ' + ago(age) + '</span>') +
    (j.status === "done" && j.finished_at ? '<span>Finished ' + h(fmtWhen(j.finished_at)) + ' ET</span>' : '<span>Started ' + h(fmtWhen(j.started_at)) + ' ET</span>') +
    eta + '</div>';
  const note = j.note ? '<div class="gb-note">' + h(j.note) + '</div>' : '';
  const x = S.canArchive ? '<button type="button" class="gb-x" data-archive="' + h(j.job_key) + '" title="Hide this job from the tab" aria-label="Hide ' + h(j.title) + '">×</button>' : '';
  const sub = (opts.link ? '<a href="' + h(opts.link.href) + '" target="_blank" rel="noopener">' + h(opts.link.label) + ' ↗</a>' : '') +
    (opts.tag ? '<a class="gb-tag" href="' + h(opts.tag.href) + '" target="_blank" rel="noopener" title="Fishing queue this backlog is left over from">Left in ' + h(opts.tag.name) + ' ↗</a>' : '');
  return '<article class="gb-job' + (needsAttn(j) ? ' attn' : '') + (j.status === "done" ? ' is-done' : '') + '" data-job="' + h(j.job_key) + '">' +
    '<div class="gb-top"><span class="gb-title">' + h(opts.title || j.title) + '</span>' +
    '<span class="gb-chip team">' + h(TEAM_LABEL[opts.team || j.team] || j.team) + '</span>' +
    '<span class="gb-chip ' + h(st) + '">' + h(STATUS_LABEL[st] || st) + '</span>' + x + '</div>' +
    (sub ? '<div class="gb-sub">' + sub + '</div>' : '') + (opts.hs || '') +
    bar + nums + meta + note + (opts.footer || '') + '</article>';
}

/* Live HubSpot size of a queue's list, in companies (read-only, refreshed by the backend every 10 min) */
function hsHtml(q){
  const L = S.lists[q.list];
  if(!L) return '';
  if(L.companies == null) return '<div class="gb-hs err">HubSpot count unavailable' + (L.error ? ' · ' + h(L.error.replace(/^hubspot /,"HubSpot ")) : '') + '</div>';
  return '<div class="gb-hs" title="Read live from HubSpot list ' + q.list + (L.object_type === "0-1" ? '. This is a contact list, counted as the distinct companies of its contacts' : '') + (L.error ? '. Last refresh failed, showing the previous count' : '') + '">' +
    '<span class="k">In HubSpot list now</span><b>' + (L.approx ? '~' : '') + num(L.companies) + '</b><span class="u">companies</span>' + (L.error ? '<span class="stale">· refresh failed</span>' : '') + '</div>';
}

/* "Backlog left" strip on a queue card, from backlog jobs tagged with that queue */
function backlogFooter(q, backlogs){
  const mine = backlogs.filter(b => b.queue === q.key);
  if(!mine.length) return '';
  const open = mine.filter(b => b.status !== "done");
  const known = open.filter(b => b.total != null);
  const left = known.reduce((a,b) => a + Math.max(0, b.total - processed(b)), 0);
  const unknown = open.length - known.length;
  let txt;
  if(!open.length) txt = '<b>Backlog cleared</b>';
  else txt = '<b>Backlog left: ' + num(left) + (unknown ? '+' : '') + '</b> companies' + (open.length > 1 ? ' across ' + open.length + ' backlogs' : '');
  return '<div class="gb-backlog' + (open.length ? '' : ' clear') + '"><span class="dot"></span><span>' + txt + '</span></div>';
}

function sectionHtml(cls, title, sub, count, inner){
  return '<section class="gb-group ' + cls + '"><div class="gb-gh"><span class="rail"></span><h3>' + h(title) + '</h3>' +
    (count != null ? '<span class="gb-count">' + count + '</span>' : '') + (sub ? '<span class="gb-gsub">' + h(sub) + '</span>' : '') + '</div>' + inner + '</section>';
}
const emptyRow = msg => '<div class="gb-none">' + h(msg) + '</div>';

function render(){
  const body = $("gbBody"); if(!body) return;
  $("gbFresh").textContent = (S.error || !S.loaded) ? "" : "Progress is reported by Grok Bot itself; queue sizes are live from HubSpot · checked " + ago(Date.now() - S.fetchedAt) + " · refreshes every 30 seconds";
  if(S.error){ body.innerHTML = '<div class="gb-empty"><b>Could not load Grok Bot progress</b>' + h(S.error) + '</div>'; syncBadge(); return; }
  if(!S.loaded){ body.innerHTML = '<div class="gb-empty"><b>Loading…</b></div>'; return; }

  const teamOk = t => S.team === "all" || t === S.team || t === "both";
  const jobs = S.jobs.filter(j => teamOk(j.team));
  const keys = new Set(jobs.map(j => j.job_key));
  const active = jobs.filter(j => j.status !== "done");
  const attn = jobs.filter(needsAttn);
  const running = active.filter(j => j.status === "running" && !isStalled(j));
  const done = jobs.filter(j => j.status === "done");
  const withTotal = active.filter(j => j.total > 0);
  const sumP = withTotal.reduce((a,j) => a + Math.min(processed(j), j.total), 0), sumT = withTotal.reduce((a,j) => a + j.total, 0);
  const qIn = QUEUES.filter(q => teamOk(q.team)).map(q => S.lists[q.list]).filter(l => l && l.companies != null);
  const inQ = qIn.length ? qIn.reduce((a,l) => a + l.companies, 0) : null;
  const none = !S.jobs.length;
  const overall = sumT ? Math.round(sumP / sumT * 100) : null;

  let out = '<div class="gb-tiles">' +
    '<div class="gb-tile"><div class="k">Running</div><div class="v">' + (none ? "–" : running.length) + '</div><div class="s">' + (none ? "nothing reported yet" : "of " + active.length + " active job" + (active.length === 1 ? "" : "s")) + '</div></div>' +
    '<div class="gb-tile' + (attn.length ? ' warn' : '') + '"><div class="k">Needs a look</div><div class="v">' + (none ? "–" : attn.length) + '</div><div class="s">paused, blocked, error or quiet</div></div>' +
    '<div class="gb-tile" title="Companies sitting in the four fishing-queue lists in HubSpot right now"><div class="k">In HubSpot queues</div><div class="v">' + (inQ == null ? "–" : num(inQ)) + '</div><div class="s">companies waiting, live</div></div>' +
    '<div class="gb-tile"><div class="k">Finished</div><div class="v">' + (none ? "–" : done.length) + '</div><div class="s">last 7 days</div></div>' +
    '<div class="gb-tile wide"><div class="k">All active jobs combined</div><div class="v">' + (overall == null ? "–" : overall + "%") + '</div>' +
      '<div class="s">' + (sumT ? num(sumP) + " of " + num(sumT) + " across " + withTotal.length + " job" + (withTotal.length === 1 ? "" : "s") + " with a total" : "no active job has a total yet") + '</div></div>' +
    '</div>';

  const ofKind = k => jobs.filter(j => j.kind === k);
  const backlogsAll = ofKind("backlog");

  /* 1. Live fishing queues: the four slots always show; extra untagged queue jobs follow */
  const qCards = [];
  QUEUES.filter(q => teamOk(q.team)).forEach(q => {
    const live = ofKind("queue").filter(j => j.queue === q.key).sort(byRank);
    const footer = backlogFooter(q, backlogsAll), hs = hsHtml(q);
    const link = { href: listHref(q), label: "HubSpot list " + q.list };
    if(!live.length) qCards.push(cardHtml(null, { title:q.name, team:q.team, link, footer, hs }));
    else live.forEach((j, i) => qCards.push(cardHtml(j, { title: live.length > 1 ? q.name + " · " + j.title : q.name, team: j.team, link, footer: i === 0 ? footer : "", hs: i === 0 ? hs : "" })));
  });
  ofKind("queue").filter(j => !QBY[j.queue]).sort(byRank).forEach(j => qCards.push(cardHtml(j)));
  out += sectionHtml("sec-queue", "Live fishing queues", "companies as they land in each HubSpot list", null, '<div class="gb-grid">' + qCards.join("") + '</div>');

  /* 2. Currently being worked */
  const cur = ofKind("current").sort(byRank);
  out += sectionHtml("sec-current", "Currently being worked", "what Grok Bot has in hand right now", cur.length,
    cur.length ? cur.map(j => cardHtml(j)).join("") : emptyRow("Nothing being worked right now."));

  /* 3. Backlogs, each tagged with the queue it is left over from */
  const bl = backlogsAll.slice().sort((a,b) => (QBY[a.queue] ? QBY[a.queue].i : 99) - (QBY[b.queue] ? QBY[b.queue].i : 99) || byRank(a,b));
  out += sectionHtml("sec-backlog", "Backlogs", "what is still left over in the fishing queues", bl.length,
    bl.length ? bl.map(j => { const q = QBY[j.queue]; return cardHtml(j, q ? { tag:{ name:q.name, href:listHref(q) } } : {}); }).join("") : emptyRow("No backlog remaining."));

  /* 4. Cold leads */
  const cold = ofKind("cold").sort(byRank);
  out += sectionHtml("sec-cold", "Cold leads", "used when Claude credits are out", cold.length,
    cold.length ? cold.map(j => cardHtml(j)).join("") : emptyRow("Not in use."));

  /* anything reported without a known kind */
  const other = ofKind("other").sort(byRank);
  if(other.length) out += sectionHtml("sec-other", "Other", "", other.length, other.map(j => cardHtml(j)).join(""));

  const titleOf = {}; S.jobs.forEach(j => titleOf[j.job_key] = j.title);
  const ev = S.events.filter(e => keys.has(e.job_key)).slice(0, 25);
  out += '<details' + (ev.length ? ' open' : '') + '><summary>Recent activity</summary>' +
    (ev.length ? '<ul class="gb-log">' + ev.map(e => '<li><span class="t">' + h(fmtWhen(e.at)) + '</span><span><span class="j">' + h(titleOf[e.job_key] || e.job_key) + ' · </span><span class="' + h(e.level) + '">' + h(e.message) + '</span></span></li>').join("") + '</ul>'
      : '<div class="gb-how">No activity messages yet. Bots add them with the <code>log</code> field on a report.</div>') + '</details>';

  out += '<details><summary>How Grok Bot reports here</summary><div class="gb-how">' +
    'One call per update. Counts are totals so far (<code>done</code>) or increments (<code>add_done</code>). A job is created by its first report and closes itself when done reaches total.' +
    '<pre>POST ' + h(API) + '/bot/report\nX-JF-Bot-Key: &lt;key&gt;\n\n{ "job_key": "jf-rtb-hits", "title": "JF RTB hits", "team": "jf", "kind": "queue", "queue": "jf-rtb-hits",\n  "total": &lt;companies in this run&gt;, "add_done": 1, "current": "&lt;company domain&gt;", "log": "&lt;one line result&gt;" }</pre>' +
    '<b>kind</b>: queue (live queue card) · current (currently being worked) · backlog (left over, add <code>queue</code> to tag it) · cold (cold leads).<br>' +
    '<b>Counts are companies</b>, never contacts: one <code>add_done</code> per company finished, however many contacts it produced.<br>' +
    '<b>queue</b>: ' + QUEUES.map(q => '<code>' + q.key + '</code>').join(" · ") + '.<br>' +
    'Also: status running|paused|blocked|error|done, skipped, failed, note, stale_after_min, reset. Full contract in <code>docs/grokbot-progress-api.md</code>.' +
    '</div></details>';

  body.innerHTML = out;
  syncBadge();
}

function syncBadge(){
  const b = $("roGrokBadge"); if(!b) return;
  const n = S.jobs.filter(needsAttn).length;
  b.hidden = !n; b.textContent = n ? String(n) : "";
  b.title = n ? n + " Grok Bot job" + (n === 1 ? "" : "s") + " need a look" : "";
}

async function load(manual){
  if(S.busy) return; S.busy = true;
  const btn = $("gbRefresh"); if(manual && btn){ btn.disabled = true; }
  try{
    const j = await call("/list");
    if(j){
      S.jobs = j.jobs || []; S.events = j.events || []; S.canArchive = j.canArchive !== false;
      S.lists = {}; (j.lists || []).forEach(l => S.lists[l.list_id] = l);
      S.skew = j.now ? Date.parse(j.now) - Date.now() : 0; S.fetchedAt = Date.now(); S.loaded = true; S.error = "";
    }
  }catch(e){ S.error = e.message || "Request failed"; }
  S.busy = false; if(btn) btn.disabled = false;
  render();
}

function init(){
  const sec = $("gbSec"); if(!sec) return;
  $("gbTeam").addEventListener("click", e => {
    const b = e.target.closest("button[data-team]"); if(!b) return;
    S.team = b.dataset.team;
    [...$("gbTeam").children].forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    render();
  });
  $("gbRefresh").addEventListener("click", () => load(true));
  sec.addEventListener("click", async e => {
    const x = e.target.closest("[data-archive]"); if(!x) return;
    const key = x.dataset.archive, j = S.jobs.find(v => v.job_key === key);
    if(!confirm("Hide \"" + (j ? j.title : key) + "\" from this tab? If Grok Bot reports on it again as running, it comes back.")) return;
    try{ await call("/archive", { method:"POST", headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ job_key:key }) }); S.jobs = S.jobs.filter(v => v.job_key !== key); render(); }
    catch(err){ alert(err.message); }
  });
  render(); load();
  setInterval(() => { if(document.visibilityState === "visible" && (!sec.hidden || Date.now() - S.fetchedAt > 120000)) load(); }, 30000);
  // keep "updated Xm ago" honest between fetches
  setInterval(() => { if(!sec.hidden && S.loaded) render(); }, 60000);
}
if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
