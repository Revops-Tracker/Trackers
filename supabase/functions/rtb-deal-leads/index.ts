// rtb-deal-leads: RTB hits that came in while the company had a missed / stalled deal (stage on the hit day,
// public.rtb_hit_stage). Feeds the BDR tracker's RTB panel and the "Missed RTB hits" section of the RTB Review Panel.
// verify_jwt=false: own auth, same as bad-data-review (jf-sso session token, sso_roster re-read on every call).
//   GET  /leads     {ok, leads:[...], recon:{...}, refreshedAt}   any signed-in roster member. Refreshes in the background when stale.
//   POST /refresh   rebuild the snapshot now (admin / revops, or X-JF-Bot-Key from bad_data_review_bot_keys)
// Per deal: current HubSpot stage + owner (a closed deal drops out, a deal owned by a non-BDR is kept out of the BDR list),
// touch after the hit (rtb_hit_stage), and the contacts to call: the contacts associated with the deal, plus the company's
// contacts with Contact.RTB TVL Due = Done (TVL verified). Companies with neither are filed on the Review Panel as item_type missed_rtb.
// Read-only against HubSpot.
// 12-01 (Vianney): a deal leaves the list for good once its stage differs from the stage on the latest hit day ("moved")
// or a meeting was booked on the company after that hit ("booked"). Worked = a touch after the LATEST hit, read live from
// the company's Last Contacted on every refresh (no 60-day limit, no wait for the 7:45 feed). Snapshot refreshes after 10 min.
//   POST /snooze {deal_id, days 1-180, reason}  /unsnooze {deal_id}  (signed-in roster member; table rtb_deal_snooze).
//   An active snooze hides the deal (state snoozed); when it ends the deal is back as open unless touched since.
// 12-01 later (Vianney): missed deals wait 24 h in the stage (state waiting); other open stages: changed within 60 days (45 until 12-15) of the
//   latest hit, or logged live_deal by RTB Step 2 (real exchange with the AE in 60 days) = live (state live_ae, AE only); else stalled (bucket stale_deal) under the booker BDR with ae_name to talk to.
//   The Historical / Re-engage flag is no longer a category.
// 12-01 later (Vianney: "any pings need to go to the BDR AND go on their tracker"): lost / Long Term Pipeline / new-company hits
//   (last 30 days) are listed too, once company TVL Due = Done (state pending_tvl until then), under the company owner BDR.
//   A no-deal lead is keyed 'co:<company id>' and leaves when the company gets a deal or a meeting is booked.
// 12-01 later (Vianney: "worked doesn't mean rebooked... what's the value of that"): no "worked" exit any more. A lead stays
//   on the list (state open) until booked / moved / closed / snoozed, or a final call outcome (NI, NISL, DNC, CST Pipeline)
//   after the hit (state out). Each lead carries the panel BDR's own call attempts + connects since the hit (or since its
//   snooze ended). 6+ attempts over 14+ days with no connect = auto-snoozed 30 days (snoozed_by "auto"). done_at /
//   done_reason feed the "Done this week" count.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HS_TOKEN = Deno.env.get("Revops CRM Hygiene") ?? Deno.env.get("HUBSPOT_TOKEN") ?? "";
const HS = "https://api.hubapi.com";
const SINCE = "2026-08-17";
const STALE_MS = 10 * 60 * 1000;
// 12-01 (Vianney): refresh at most every 10 minutes, and only 8:30am-7pm Eastern ("otherwise overkill"). Outside those hours
// the panel shows the last snapshot (snoozes still apply).
const inWorkHours = () => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date());
  const m = Number(p.find((x) => x.type === "hour")?.value ?? 0) * 60 + Number(p.find((x) => x.type === "minute")?.value ?? 0);
  return m >= 8 * 60 + 30 && m < 19 * 60;
};
// calendar day in Toronto (hit dates are Toronto days)
const etDay = (v: unknown) => { const t = Date.parse(String(v ?? "")); return isNaN(t) ? null : new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }); };
const BDR_OWNERS: Record<string, string> = { "93657006": "Issa Hattar", "186687854": "Brandon Cameron" };
const AE_OWNERS: Record<string, string> = { "42864102": "Dipen Mistry" };
const OWNER_NAMES: Record<string, string> = { ...BDR_OWNERS, ...AE_OWNERS };
const MISSED_STAGES = new Set(["1244461173", "1256074312"]);   // Reschedule Needed, Proposal No-Show
const LIVE_STAGE_DAYS = 60;   // 12-15 (Vianney): was 45
// HubSpot call dispositions (hs_call_disposition GUID prefixes, portal 1905790)
const FINAL_DISP: Record<string, string> = { "9a63d3a0": "Not Interested", "a44df67d": "Not In Swimlane", "973e0adf": "Do Not Contact", "86318264": "CST Pipeline" };
const NO_CONNECT_DISP = new Set(["73a0d17f", "9d9162e7", "b2cf5968", "a4c4c377", "17b47fee", "69638342", "a0e82f0b", "1a79b315",
  "6b2f7804", "bcc6338b", "58e333f8", "d16be54f", "9594adb2", "b02c09d6", "ff5751e1"]);   // no answer, busy, voicemail, live msg, wrong no., reception, SMS, test
const DISP_LABEL: Record<string, string> = { ...FINAL_DISP, "73a0d17f": "No answer", "9d9162e7": "Busy", "b2cf5968": "Left voicemail",
  "a4c4c377": "Left live message", "17b47fee": "Wrong number", "f240bbac": "Connected", "edb294a3": "Connect incomplete", "e071eee4": "Not now",
  "39977af3": "Not me", "21a63008": "Referred", "1e8aa17c": "Needs attention", "7a0db7e0": "No longer with company", "8c149a8e": "Activated lead",
  "ac195279": "Discovery booked", "16b11f63": "Meeting rebook", "e16b4c87": "Meeting confirmation" };
const COLD_ATTEMPTS = 6, COLD_DAYS = 14, COLD_SNOOZE_DAYS = 30;
const CLOSED = new Set(["closedwon", "closedlost", "1287894110", "1287894111", "138122", "138123", "1244474161", "1287894099", "1448429622"]);
const STAGE_LABEL: Record<string, string> = {
  "1244461173": "Reschedule Needed", "1256074312": "Proposal No-Show", "1300928": "Discovery", "qualifiedtobuy": "Diagnosis",
  "presentationscheduled": "Design/Audit", "decisionmakerboughtin": "Prop Review/Contract", "1252204292": "Stuck; Prop Update",
  "1252204293": "Stuck; Contract Review", "contractsent": "Contract Review", "1276567308": "Verbal Agreement",
  "1148737094": "Long Term Pipeline", "1482939177": "Design/Audit - No Show", "closedlost": "Closed lost", "closedwon": "Closed won",
};

const ORIGIN_OK = [/^https?:\/\/localhost(:\d+)?$/, /^https:\/\/revops-tracker\.github\.io$/, /^https:\/\/([a-z0-9-]+\.)*jumpfactor\.(net|co)$/];
function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  const h: Record<string, string> = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, content-type, x-jf-bot-key", "Access-Control-Max-Age": "600", "Vary": "Origin" };
  if (ORIGIN_OK.some((r) => r.test(o))) h["Access-Control-Allow-Origin"] = o;
  return h;
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(req) } });

const enc = new TextEncoder();
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
let keyP: Promise<CryptoKey> | null = null;
const hkey = () => (keyP ??= crypto.subtle.importKey("raw", enc.encode("jf-sso:" + SRK), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]));
async function verify(token: string): Promise<{ email: string } | null> {
  try {
    const [raw, sig] = token.split(".");
    if (!raw || !sig) return null;
    if (!(await crypto.subtle.verify("HMAC", await hkey(), unb64u(sig), enc.encode(raw)))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(raw)));
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}
async function rest(path: string, init: RequestInit = {}) {
  const res = await fetch(SUPABASE_URL + "/rest/v1/" + path, { ...init, headers: { apikey: SRK, Authorization: "Bearer " + SRK, "Content-Type": "application/json", ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error("db " + res.status + ": " + text);
  return text ? JSON.parse(text) : null;
}
async function person(req: Request) {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer (.+)$/);
  const p = m ? await verify(m[1]) : null;
  if (!p) return null;
  const r = (await rest("sso_roster?select=email,role,access&email=eq." + encodeURIComponent(String(p.email).toLowerCase())))?.[0];
  return r ? { email: r.email as string, role: r.role as string, access: (r.access ?? []) as string[] } : null;
}
async function isBot(req: Request) {
  const k = (req.headers.get("x-jf-bot-key") ?? "").trim();
  if (k.length < 20) return false;
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(k)))).map((b) => b.toString(16).padStart(2, "0")).join("");
  return !!(await rest("bad_data_review_bot_keys?select=label&revoked_at=is.null&key_sha256=eq." + hash))?.[0];
}

// ---- JF TVL ICP titles (tiers 1-3 of the tvl-linkedin-verification skill), matched by pattern ----
function icpTier(title: string): number {
  const t = " " + (title || "").toLowerCase().replace(/[^a-z0-9&/+ -]/g, " ").replace(/\s+/g, " ") + " ";
  if (!t.trim() || /\b(assistant|intern|former|retired|ex-)\b/.test(t)) return 0;
  const chief = /\bchief (executive|operating|operations|operational|technology|technical|financial|information|marketing|revenue) officer\b/.test(t) && !/security|data|people|product|compliance/.test(t);
  if (chief || /\b(ceo|coo|cto|cfo|cio|cmo|cro)\b/.test(t) || /\bpresident\b/.test(t) || /\b(co-?)?(owner|founder)\b/.test(t)
    || /\bmanaging partner\b/.test(t)
    || (/\bvice president\b|\bvp\b/.test(t) && !/\b(vice president|vp)\b[ ,/-]*(of |for )?(software|security|engineering|technology|technical|development|it|i t|ucaas|analytics|telecom|voice|information|infrastructure|architecture|product|hr|human|finance|financial|customer|support|service|services|delivery|client|data|network|cloud|systems|solutions)\b/.test(t))
    || (/\bpartner\b/.test(t) && !/channel|alliance|partnership|partner (manager|development|account|success)|account/.test(t))) return 1;
  if (/\b(sales|business development|marketing) (manager|director)\b|\b(manager|director|head) of (sales|business development|marketing)\b|\bmanaging director\b|\bdirector of operations\b|\bhead of sales\b/.test(t)) return 2;
  if (/\boperations manager\b|\bregional manager\b/.test(t)) return 3;
  return 0;
}

// ---- HubSpot ----
async function hs(path: string, body?: unknown) {
  const res = await fetch(HS + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + HS_TOKEN, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  if (!res.ok && res.status !== 207) throw new Error("HubSpot " + res.status + " " + path + ": " + t.slice(0, 200));
  return t ? JSON.parse(t) : {};
}
const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const day = (v: unknown) => { const s = String(v ?? ""); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : /^\d{12,}$/.test(s) ? new Date(+s).toISOString().slice(0, 10) : null; };

let running: Promise<unknown> | null = null;
async function refresh() {
  if (!HS_TOKEN) throw new Error("HubSpot token is not configured");
  const started = new Date().toISOString();
  // 12-01 (Vianney: "only stuff that doesn't go into 7 day or the rtb hits list goes on the tracker, which by definition is
  // deals with hits ONLY"): no-deal companies ('co:<id>' leads) go to the 7-day list (20540 = companies with no deal), so
  // they are dropped here. Lost / Long Term Pipeline deals stay.
  const cands: any[] = ((await rest("rpc/rtb_deal_candidates", { method: "POST", body: JSON.stringify({ p_since: SINCE }) }) ?? []) as any[])
    .filter((x) => /^\d+$/.test(String(x.deal_id)));
  // current deals
  const deals = new Map<string, any>();
  const dealIds = cands.map((x) => String(x.deal_id)).filter((id) => /^\d+$/.test(id));   // 'co:<id>' = a no-deal company lead
  for (const c of chunks(dealIds, 100)) {
    const r = await hs("/crm/v3/objects/deals/batch/read", { properties: ["dealname", "dealstage", "hubspot_owner_id", "notes_last_contacted", "hs_v2_date_entered_current_stage", "createdate", "bdr_who_booked"], inputs: c.map((id) => ({ id })) });
    for (const d of r.results ?? []) deals.set(String(d.id), d.properties);
  }
  // company -> contacts
  const companyIds = [...new Set(cands.map((x) => x.company_id).filter(Boolean).map(String))];
  const byCo = new Map<string, string[]>();
  for (const c of chunks(companyIds, 100)) {
    const r = await hs("/crm/v4/associations/companies/contacts/batch/read", { inputs: c.map((id) => ({ id })) });
    for (const x of r.results ?? []) byCo.set(String(x.from?.id), (x.to ?? []).map((t: any) => String(t.toObjectId)));
  }
  const byDeal = new Map<string, string[]>();
  for (const c of chunks(dealIds, 100)) {
    const r = await hs("/crm/v4/associations/deals/contacts/batch/read", { inputs: c.map((id) => ({ id })) });
    for (const x of r.results ?? []) byDeal.set(String(x.from?.id), (x.to ?? []).map((t: any) => String(t.toObjectId)));
  }
  const contactIds = [...new Set([...byCo.values()].flat(), ...[...byDeal.values()].flat())];
  const contacts = new Map<string, any>();
  for (const c of chunks(contactIds, 100)) {
    const r = await hs("/crm/v3/objects/contacts/batch/read", { properties: ["firstname", "lastname", "jobtitle", "contactrtb_bad_contact", "contacttvl_rtb_due"], inputs: c.map((id) => ({ id })) });
    for (const x of r.results ?? []) contacts.set(String(x.id), x.properties);
  }
  const compNames = new Map<string, string>();
  const comps = new Map<string, any>();
  for (const c of chunks(companyIds, 100)) {
    const r = await hs("/crm/v3/objects/companies/batch/read", { properties: ["name", "notes_last_contacted", "hs_last_logged_call_date", "hs_last_booked_meeting_date", "hubspot_owner_id", "company_rtb_tvl_due", "num_associated_deals"], inputs: c.map((id) => ({ id })) });
    for (const x of r.results ?? []) { compNames.set(String(x.id), x.properties?.name ?? ""); comps.set(String(x.id), x.properties ?? {}); }
  }
  // deal stage on each hit day (rtb_hit_stage), to spot a deal that has moved since its latest hit
  const hitStage = new Map<string, string>();
  for (const c of chunks(cands.map((x) => String(x.deal_id)), 100)) {
    const r: any[] = await rest("rtb_hit_stage?select=deal_id,hit_date,deal_stage&deal_id=in.(" + c.map((id) => '"' + id + '"').join(",") + ")") ?? [];
    for (const h of r) hitStage.set(String(h.deal_id) + "|" + h.hit_date, String(h.deal_stage ?? ""));
  }
  // calls on each company / deal (attempts, connects, final outcomes after the hit)
  const callsOf = new Map<string, Set<string>>();   // "co:<id>" / "deal:<id>" -> call ids
  const assoc = async (from: string, ids: string[], key: string) => {
    for (const c of chunks(ids, 100)) {
      const r = await hs("/crm/v4/associations/" + from + "/calls/batch/read", { inputs: c.map((id) => ({ id })) });
      for (const x of r.results ?? []) callsOf.set(key + String(x.from?.id), new Set((x.to ?? []).map((t: any) => String(t.toObjectId))));
    }
  };
  await assoc("companies", companyIds, "co:");
  await assoc("deals", dealIds, "deal:");
  const callIds = [...new Set([...callsOf.values()].flatMap((s) => [...s]))];
  const calls = new Map<string, { at: number; owner: string; disp: string; dur: number }>();
  const sinceMs = Date.parse(SINCE + "T00:00:00-05:00");
  for (const c of chunks(callIds, 100)) {
    const r = await hs("/crm/v3/objects/calls/batch/read", { properties: ["hs_timestamp", "hubspot_owner_id", "hs_call_disposition", "hs_call_duration"], inputs: c.map((id) => ({ id })) });
    for (const x of r.results ?? []) {
      const p = x.properties ?? {}, at = Date.parse(p.hs_timestamp ?? "");
      if (isNaN(at) || at < sinceMs) continue;
      calls.set(String(x.id), { at, owner: String(p.hubspot_owner_id ?? ""), disp: String(p.hs_call_disposition ?? "").slice(0, 8), dur: Number(p.hs_call_duration) || 0 });
    }
  }
  const snoozes: any[] = await rest("rtb_deal_snooze?select=*") ?? [];
  const snzBy = new Map(snoozes.map((s) => [String(s.deal_id), s]));
  const todayET = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const autoSnooze: any[] = [];

  const rows: any[] = [];
  for (const c of cands) {
    const noDeal = !/^\d+$/.test(String(c.deal_id));
    const d = deals.get(String(c.deal_id)) ?? {};
    const stage = String(d.dealstage ?? "");
    const owner = String(d.hubspot_owner_id ?? "");
    const co = comps.get(String(c.company_id)) ?? {};
    const lastHit = String(c.last_hit);
    const hitDayStage = hitStage.get(String(c.deal_id) + "|" + lastHit) ?? "";
    const moved = !!(hitDayStage && stage && stage !== hitDayStage);
    const booked = (etDay(co.hs_last_booked_meeting_date) ?? "") > lastHit;
    // touch after the latest hit: the feed's touch (if on/after the latest hit day), else the company's Last Contacted
    let touchAt = c.touch_at && (etDay(c.touch_at) ?? "") >= lastHit ? c.touch_at : null;
    let touchType = touchAt ? c.touch_type : null, touchBy = touchAt ? c.touch_by : null;
    if (!touchAt && (etDay(co.notes_last_contacted) ?? "") >= lastHit) {
      touchAt = new Date(Date.parse(co.notes_last_contacted)).toISOString();
      touchType = co.hs_last_logged_call_date && co.hs_last_logged_call_date === co.notes_last_contacted ? "call" : "contact";
      touchBy = null;
    }
    // 12-01 (Vianney): missed (Reschedule Needed / Proposal No-Show) shows after 24 h in the stage. Any other open stage:
    // stage changed within 60 days of the latest hit, or a live_deal hit = live (AE only, not on this panel); otherwise stalled = this panel
    // under the BDR who booked it (then deal owner / company owner if a BDR), with the AE to talk to first.
    // 12-01 later (Vianney): every BDR ping is on the panel. Lost / Long Term Pipeline / new-company hits (last 30 days) show
    // once the company's TVL Due is Done (contacts uploaded = the BDR was pinged), under the company owner BDR.
    const entered = Date.parse(String(d.dealstage ? (d.hs_v2_date_entered_current_stage || d.createdate || "") : ""));
    const coOwner = String(co.hubspot_owner_id ?? "");
    const hitBucket = String(c.bucket || "");
    const isMissed = MISSED_STAGES.has(stage);
    const history = noDeal || hitBucket === "lost_deal" || hitBucket === "long_term" || hitBucket === "net_new" || hitBucket === "crm_no_deal";
    let bucket = noDeal ? "net_new" : hitBucket === "lost_deal" ? "lost_deal" : hitBucket === "long_term" ? "long_term" : isMissed ? "missed_deal" : "stale_deal";
    let panelOwner = owner, aeName: string | null = null, live = false, waiting = false, pendingTvl = false;
    const booker = Object.keys(BDR_OWNERS).find((id) => BDR_OWNERS[id].toLowerCase() === String(d.bdr_who_booked ?? "").trim().toLowerCase());
    const pinged = BDR_OWNERS[String(c.bdr_id ?? "")] ? String(c.bdr_id) : "";   // the BDR Step 2 pinged (rtb_hit_stage.bdr_id)
    if (history) {
      // the BDR who was pinged, else the same order as Step 2 Assign BDR: booker, deal owner if a BDR, company owner if a BDR
      panelOwner = pinged || booker || (BDR_OWNERS[owner] ? owner : BDR_OWNERS[coOwner] ? coOwner : owner);
      pendingTvl = String(co.company_rtb_tvl_due ?? "") !== "Done";
    } else if (isMissed) {
      panelOwner = pinged || owner;
      waiting =!isNaN(entered) && Date.now() - entered < 24 * 3600 * 1000;
    } else if (stage && !CLOSED.has(stage)) {
      const hitStart = Date.parse(lastHit + "T00:00:00-05:00");
      live = hitBucket === "live_deal" || (!isNaN(entered) && hitStart - entered <= LIVE_STAGE_DAYS * 864e5);
      panelOwner = pinged || booker || (BDR_OWNERS[owner] ? owner : BDR_OWNERS[coOwner] ? coOwner : owner);
      aeName = AE_OWNERS[owner] ?? AE_OWNERS[coOwner] ?? Object.values(AE_OWNERS)[0] ?? null;
    }
    // closed = won / DQ / gone (a lost deal is expected to be closed lost; it leaves if it moves out of that stage)
    const gone = noDeal ? false : !deals.has(String(c.deal_id));
    const closedNow = !noDeal && (stage === "closedwon" || stage === "1244474161" || (CLOSED.has(stage) && bucket !== "lost_deal"));
    const newDeal = noDeal && Number(co.num_associated_deals || 0) > 0;
    // calls since the hit (or since a snooze on this lead ended, if later)
    const snz = snzBy.get(String(c.deal_id));
    const winDay = snz && snz.snoozed_until <= todayET && snz.snoozed_until > lastHit ? String(snz.snoozed_until) : lastHit;
    const winStart = Date.parse(winDay + "T00:00:00-05:00");
    const ids = new Set([...(callsOf.get("co:" + c.company_id) ?? []), ...(noDeal ? [] : callsOf.get("deal:" + c.deal_id) ?? [])]);
    const after = [...ids].map((id) => calls.get(id)).filter((x): x is NonNullable<typeof x> => !!x && x.at >= winStart).sort((a, b) => a.at - b.at);
    const mine = after.filter((x) => x.owner === panelOwner);
    const isConnect = (x: { disp: string; dur: number }) => x.disp ? !NO_CONNECT_DISP.has(x.disp) : x.dur >= 60000;
    const connects = mine.filter(isConnect).length;
    const finalCall = [...after].reverse().find((x) => FINAL_DISP[x.disp]);
    const lastMine = mine[mine.length - 1];
    // done (left the list) - when and why, for the "Done this week" count
    let doneAt: string | null = null, doneReason: string | null = null;
    if (moved) { doneAt = isNaN(entered) ? null : new Date(entered).toISOString(); doneReason = "Stage moved to " + (STAGE_LABEL[stage] ?? stage); }
    else if (booked) { doneAt = new Date(Date.parse(co.hs_last_booked_meeting_date)).toISOString(); doneReason = "Meeting booked"; }
    else if (newDeal) { doneAt = null; doneReason = "Deal created"; }
    else if (finalCall) { doneAt = new Date(finalCall.at).toISOString(); doneReason = FINAL_DISP[finalCall.disp]; }
    const state = gone || closedNow ? "closed" : moved ? "moved" : booked || newDeal ? "booked"
      : live ? "live_ae" : !BDR_OWNERS[panelOwner] ? "other_owner" : pendingTvl ? "pending_tvl" : waiting ? "waiting" : finalCall ? "out" : "open";
    // cold: 6+ own attempts over 14+ days, never connected -> auto-snooze 30 days (unless a snooze is active)
    if (state === "open" && mine.length >= COLD_ATTEMPTS && !connects && Date.now() - mine[0].at >= COLD_DAYS * 864e5 && !(snz && snz.snoozed_until > todayET)) {
      autoSnooze.push({ deal_id: String(c.deal_id), snoozed_until: new Date(Date.now() + COLD_SNOOZE_DAYS * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }),
        reason: mine.length + " calls since " + winDay + ", no connect", snoozed_by: "auto", snoozed_at: new Date().toISOString() });
    }
    const src = new Map<string, string>();
    for (const id of byDeal.get(String(c.deal_id)) ?? []) src.set(id, "deal");
    for (const id of byCo.get(String(c.company_id)) ?? []) {
      if (String(contacts.get(id)?.contacttvl_rtb_due ?? "") === "Done") src.set(id, src.has(id) ? "both" : "tvl");
    }
    const list = [...src.entries()].map(([id, how]) => {
      const p = contacts.get(id) ?? {};
      return { id, how, name: [p.firstname, p.lastname].filter(Boolean).join(" ") || "(no name)", title: p.jobtitle ?? "", tier: icpTier(p.jobtitle ?? ""), bad: String(p.contactrtb_bad_contact ?? "") === "True" };
    // 12-01 (Vianney: "there should always be a contact on the deal"): a contact ON the deal always shows, even if
    // RTB Bad Contact = True (flagged = true, the panel notes it); a TVL-only contact that is flagged stays hidden.
    }).filter((x) => !x.bad || x.how !== "tvl")
      .sort((a, b) => (a.how === "tvl" ? 1 : 0) - (b.how === "tvl" ? 1 : 0) || (a.tier || 9) - (b.tier || 9) || a.name.localeCompare(b.name))
      .filter((x, i, a) => a.findIndex((y) => y.name.toLowerCase() === x.name.toLowerCase()) === i)
      .slice(0, 8).map(({ bad, ...x }) => bad ? { ...x, flagged: true } : x);
    rows.push({
      deal_id: String(c.deal_id), company_id: c.company_id, domain: c.domain, company_name: compNames.get(String(c.company_id)) || c.domain,
      deal_name: d.dealname ?? null, bucket, first_hit: c.first_hit, last_hit: c.last_hit, hits: Number(c.hits) || 1, ae_name: aeName,
      deal_stage: stage || null, deal_stage_label: STAGE_LABEL[stage] ?? stage, owner_id: panelOwner || null, owner_name: OWNER_NAMES[panelOwner] ?? (panelOwner || null),
      last_contacted: day(d.notes_last_contacted), touch_at: touchAt, touch_type: touchType, touch_by: touchBy,
      state, contacts: list, refreshed_at: new Date().toISOString(),
      attempts: mine.length, connects, last_attempt_at: lastMine ? new Date(lastMine.at).toISOString() : null,
      last_outcome: lastMine ? (DISP_LABEL[lastMine.disp] ?? (lastMine.disp ? "Other outcome" : lastMine.dur >= 60000 ? "Connected" : "No outcome logged")) : null,
      done_at: doneAt, done_reason: doneReason,
    });
  }
  if (autoSnooze.length) await rest("rtb_deal_snooze?on_conflict=deal_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(autoSnooze) });
  for (const part of chunks(rows, 200)) {
    await rest("rtb_deal_leads?on_conflict=deal_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(part) });
  }
  await rest("rtb_deal_leads?refreshed_at=lt." + encodeURIComponent(started), { method: "DELETE" });

  // Review Panel: open BDR deals whose company has no ICP-title contact. Never re-added once a reviewer decided (any status).
  const need = rows.filter((r) => r.state === "open" && !r.contacts.length && (r.bucket === "missed_deal" || r.bucket === "stale_deal"));
  let filed = 0;
  if (need.length) {
    const keys = need.map((r) => "missed:" + r.deal_id);
    const have = await rest("bad_data_review?select=lead_key&item_type=eq.missed_rtb&lead_key=in.(" + keys.map((k) => '"' + k + '"').join(",") + ")") ?? [];
    const seen = new Set(have.map((h: any) => h.lead_key));
    const add = need.filter((r) => !seen.has("missed:" + r.deal_id)).map((r) => ({
      item_type: "missed_rtb", lead_key: "missed:" + r.deal_id, company_id: r.company_id, company_name: r.company_name, domain: r.domain, source_queue: "20129",
      run_date: r.last_hit, added_by: "rtb-deal-leads",
      reason: (r.bucket === "missed_deal" ? "Missed meeting" : r.bucket === "stale_deal" ? "Stalled deal" : "Re-engage deal") + " (" + (r.deal_stage_label || "open deal") + ", owner " + (r.owner_name || "?") + ") hit the site on " + r.last_hit + ". The deal has no associated contact and the company has no TVL-verified contact, so it is not on the BDR panel.",
      note: "HubSpot deal https://app.hubspot.com/contacts/1905790/record/0-3/" + r.deal_id + " . Associate a contact to the deal or get one TVL verified, then tick as handled.",
    }));
    if (add.length) { await rest("bad_data_review", { method: "POST", body: JSON.stringify(add) }); filed = add.length; }
  }
  const okKeys = rows.filter((r) => r.state !== "open" || r.contacts.length).map((r) => "missed:" + r.deal_id);
  let autoClosed = 0;
  if (okKeys.length) {
    const upd = await rest("bad_data_review?item_type=eq.missed_rtb&status=eq.pending&lead_key=in.(" + okKeys.map((k) => '"' + k + '"').join(",") + ")&select=id", {
      method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "ticked", reviewed_by: "rtb-deal-leads (contact found or deal moved)", reviewed_at: new Date().toISOString() }),
    });
    autoClosed = upd?.length ?? 0;
  }
  const count = (s: string) => rows.filter((r) => r.state === s).length;
  return { candidates: rows.length, open: count("open"), out: count("out"), auto_snoozed: autoSnooze.length, waiting: count("waiting"), pending_tvl: count("pending_tvl"), live_ae: count("live_ae"), closed: count("closed"), other_owner: count("other_owner"), moved: count("moved"), booked: count("booked"),
    open_with_contact: rows.filter((r) => r.state === "open" && r.contacts.length).length, open_no_contact: need.length, filed_to_review: filed, auto_closed: autoClosed };
}
function kick() { running ??= refresh().finally(() => { running = null; }); return running; }

Deno.serve(async (req) => {
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    const sub = new URL(req.url).pathname.replace(/^.*?\/rtb-deal-leads/, "") || "/";
    const bot = await isBot(req);
    const me = bot ? null : await person(req);
    if (!bot && !me) return json(req, { ok: false, error: "not signed in" }, 401);
    if (sub === "/refresh" && req.method === "POST") {
      if (!bot && !(me!.role === "admin" || me!.access.includes("revops"))) return json(req, { ok: false, error: "no access to refresh" }, 403);
      return json(req, { ok: true, ...(await kick() as object) });
    }
    // snooze: a BDR hides a deal for N days (any signed-in roster member; recorded by email)
    if ((sub === "/snooze" || sub === "/unsnooze") && req.method === "POST") {
      if (!me) return json(req, { ok: false, error: "sign in to snooze" }, 403);
      const b = await req.json().catch(() => ({}));
      const dealId = String(b.deal_id ?? "").trim();
      if (!/^(co:)?\d+$/.test(dealId)) return json(req, { ok: false, error: "bad deal_id" }, 400);
      if (sub === "/unsnooze") { await rest("rtb_deal_snooze?deal_id=eq." + encodeURIComponent(dealId), { method: "DELETE" }); return json(req, { ok: true }); }
      const days = Math.round(Number(b.days));
      if (!(days >= 1 && days <= 180)) return json(req, { ok: false, error: "days must be 1-180" }, 400);
      const until = new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
      await rest("rtb_deal_snooze?on_conflict=deal_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ deal_id: dealId, snoozed_until: until, reason: String(b.reason ?? "").trim().slice(0, 300) || null, snoozed_by: me.email, snoozed_at: new Date().toISOString() }) });
      return json(req, { ok: true, snoozed_until: until });
    }
    if (sub === "/leads" && req.method === "GET") {
      let rows: any[] = await rest("rtb_deal_leads?select=*&order=last_hit.desc&limit=1000") ?? [];
      const newest = rows.reduce((m, r) => Math.max(m, Date.parse(r.refreshed_at)), 0);
      if (!rows.length) { await kick(); rows = await rest("rtb_deal_leads?select=*&order=last_hit.desc&limit=1000") ?? []; }
      else if (Date.now() - newest > STALE_MS && inWorkHours()) {
        // stale: refresh now so a BDR sees today's calls; give up waiting after 12 s and serve the old snapshot
        const p = kick().catch((e) => { console.error("refresh", e); });
        (globalThis as any).EdgeRuntime?.waitUntil?.(p);
        const done = await Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 12000))]);
        if (done) rows = await rest("rtb_deal_leads?select=*&order=last_hit.desc&limit=1000") ?? rows;
      }
      // snoozes: active -> "snoozed"; ended -> back on the list (open), tagged until the BDR calls it again
      const snz: any[] = await rest("rtb_deal_snooze?select=*") ?? [];
      const sBy = new Map(snz.map((s) => [String(s.deal_id), s]));
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
      rows = rows.map((r) => {
        const s = sBy.get(String(r.deal_id));
        if (!s || r.state !== "open") return r;
        const snooze = { until: s.snoozed_until, reason: s.reason, by: s.snoozed_by, at: s.snoozed_at };
        if (s.snoozed_until > today) return { ...r, state: "snoozed", snooze };
        const calledSince = r.last_attempt_at && (etDay(r.last_attempt_at) ?? "") >= s.snoozed_until;
        return { ...r, back_from_snooze: calledSince ? null : s.snoozed_until, snooze };
      });
      // done this week (Mon-Sun, Toronto): left the list by booking, stage move or a final call outcome
      const dow = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7;
      const weekStart = new Date(Date.parse(today + "T12:00:00Z") - dow * 864e5).toISOString().slice(0, 10);
      const isDone = (r: any) => ["booked", "moved", "out"].includes(r.state) && BDR_OWNERS[String(r.owner_id ?? "")] && r.done_at && (etDay(r.done_at) ?? "") >= weekStart;
      const by = (s: string) => rows.filter((r) => r.state === s).length;
      return json(req, { ok: true, week_start: weekStart, leads: rows.filter((r) => r.state === "open" || r.state === "snoozed" || isDone(r)).map((r) => isDone(r) ? { ...r, done_this_week: true } : r),
        recon: { candidates: rows.length, open: by("open"), out: by("out"), snoozed: by("snoozed"), waiting: by("waiting"), pending_tvl: by("pending_tvl"), live_ae: by("live_ae"), closed: by("closed"), other_owner: by("other_owner"), moved: by("moved"), booked: by("booked"), open_no_contact: rows.filter((r) => r.state === "open" && !(r.contacts ?? []).length).length },
        refreshedAt: rows.length ? new Date(Math.max(...rows.map((r) => Date.parse(r.refreshed_at)))).toISOString() : null });
    }
    return json(req, { ok: false, error: "not found" }, 404);
  } catch (e) {
    console.error("rtb-deal-leads", e);
    return json(req, { ok: false, error: "server error" }, 500);
  }
});
