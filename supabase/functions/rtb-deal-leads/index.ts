// rtb-deal-leads: RTB hits that came in while the company had a missed / stalled / re-engage deal (stage on the hit day,
// public.rtb_hit_stage). Feeds the BDR tracker's RTB panel and the "Missed RTB hits" section of the RTB Review Panel.
// verify_jwt=false: own auth, same as bad-data-review (jf-sso session token, sso_roster re-read on every call).
//   GET  /leads     {ok, leads:[...], recon:{...}, refreshedAt}   any signed-in roster member. Refreshes in the background when stale.
//   POST /refresh   rebuild the snapshot now (admin / revops, or X-JF-Bot-Key from bad_data_review_bot_keys)
// Per deal: current HubSpot stage + owner (a closed deal drops out, a deal owned by a non-BDR is kept out of the BDR list),
// touch after the hit (rtb_hit_stage), and the contacts to call: the contacts associated with the deal, plus the company's
// contacts with Contact.RTB TVL Due = Done (TVL verified). Companies with neither are filed on the Review Panel as item_type missed_rtb.
// Read-only against HubSpot.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HS_TOKEN = Deno.env.get("Revops CRM Hygiene") ?? Deno.env.get("HUBSPOT_TOKEN") ?? "";
const HS = "https://api.hubapi.com";
const SINCE = "2026-08-17";
const STALE_MS = 3 * 3600 * 1000;
const BDR_OWNERS: Record<string, string> = { "93657006": "Issa Hattar", "186687854": "Brandon Cameron" };
const OWNER_NAMES: Record<string, string> = { ...BDR_OWNERS, "42864102": "Dipen Mistry" };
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
  const cands: any[] = await rest("rpc/rtb_deal_candidates", { method: "POST", body: JSON.stringify({ p_since: SINCE }) }) ?? [];
  // current deals
  const deals = new Map<string, any>();
  for (const c of chunks(cands.map((x) => String(x.deal_id)), 100)) {
    const r = await hs("/crm/v3/objects/deals/batch/read", { properties: ["dealname", "dealstage", "hubspot_owner_id", "notes_last_contacted"], inputs: c.map((id) => ({ id })) });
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
  for (const c of chunks(cands.map((x) => String(x.deal_id)), 100)) {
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
  for (const c of chunks(companyIds, 100)) {
    const r = await hs("/crm/v3/objects/companies/batch/read", { properties: ["name"], inputs: c.map((id) => ({ id })) });
    for (const x of r.results ?? []) compNames.set(String(x.id), x.properties?.name ?? "");
  }

  const rows: any[] = [];
  for (const c of cands) {
    const d = deals.get(String(c.deal_id)) ?? {};
    const stage = String(d.dealstage ?? "");
    const owner = String(d.hubspot_owner_id ?? "");
    const state = !deals.has(String(c.deal_id)) ? "closed" : CLOSED.has(stage) ? "closed" : !BDR_OWNERS[owner] ? "other_owner" : c.touch_at ? "worked" : "open";
    const src = new Map<string, string>();
    for (const id of byDeal.get(String(c.deal_id)) ?? []) src.set(id, "deal");
    for (const id of byCo.get(String(c.company_id)) ?? []) {
      if (String(contacts.get(id)?.contacttvl_rtb_due ?? "") === "Done") src.set(id, src.has(id) ? "both" : "tvl");
    }
    const list = [...src.entries()].map(([id, how]) => {
      const p = contacts.get(id) ?? {};
      return { id, how, name: [p.firstname, p.lastname].filter(Boolean).join(" ") || "(no name)", title: p.jobtitle ?? "", tier: icpTier(p.jobtitle ?? ""), bad: String(p.contactrtb_bad_contact ?? "") === "True" };
    }).filter((x) => !x.bad)
      .sort((a, b) => (a.how === "tvl" ? 1 : 0) - (b.how === "tvl" ? 1 : 0) || (a.tier || 9) - (b.tier || 9) || a.name.localeCompare(b.name))
      .filter((x, i, a) => a.findIndex((y) => y.name.toLowerCase() === x.name.toLowerCase()) === i)
      .slice(0, 8).map(({ bad, ...x }) => x);
    rows.push({
      deal_id: String(c.deal_id), company_id: c.company_id, domain: c.domain, company_name: compNames.get(String(c.company_id)) || c.domain,
      deal_name: d.dealname ?? null, bucket: c.bucket, first_hit: c.first_hit, last_hit: c.last_hit, hits: Number(c.hits) || 1,
      deal_stage: stage || null, deal_stage_label: STAGE_LABEL[stage] ?? stage, owner_id: owner || null, owner_name: OWNER_NAMES[owner] ?? (owner || null),
      last_contacted: day(d.notes_last_contacted), touch_at: c.touch_at, touch_type: c.touch_type, touch_by: c.touch_by,
      state, contacts: list, refreshed_at: new Date().toISOString(),
    });
  }
  for (const part of chunks(rows, 200)) {
    await rest("rtb_deal_leads?on_conflict=deal_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(part) });
  }
  await rest("rtb_deal_leads?refreshed_at=lt." + encodeURIComponent(started), { method: "DELETE" });

  // Review Panel: open BDR deals whose company has no ICP-title contact. Never re-added once a reviewer decided (any status).
  const need = rows.filter((r) => r.state === "open" && !r.contacts.length);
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
  return { candidates: rows.length, open: count("open"), worked: count("worked"), closed: count("closed"), other_owner: count("other_owner"),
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
    if (sub === "/leads" && req.method === "GET") {
      let rows: any[] = await rest("rtb_deal_leads?select=*&order=last_hit.desc&limit=1000") ?? [];
      const newest = rows.reduce((m, r) => Math.max(m, Date.parse(r.refreshed_at)), 0);
      if (!rows.length) { await kick(); rows = await rest("rtb_deal_leads?select=*&order=last_hit.desc&limit=1000") ?? []; }
      else if (Date.now() - newest > STALE_MS) { (globalThis as any).EdgeRuntime?.waitUntil?.(kick().catch((e) => console.error("refresh", e))); }
      const by = (s: string) => rows.filter((r) => r.state === s).length;
      return json(req, { ok: true, leads: rows.filter((r) => r.state === "open" || r.state === "worked"),
        recon: { candidates: rows.length, open: by("open"), worked: by("worked"), closed: by("closed"), other_owner: by("other_owner"), open_no_contact: rows.filter((r) => r.state === "open" && !(r.contacts ?? []).length).length },
        refreshedAt: rows.length ? new Date(Math.max(...rows.map((r) => Date.parse(r.refreshed_at)))).toISOString() : null });
    }
    return json(req, { ok: false, error: "not found" }, 404);
  } catch (e) {
    console.error("rtb-deal-leads", e);
    return json(req, { ok: false, error: "server error" }, 500);
  }
});
