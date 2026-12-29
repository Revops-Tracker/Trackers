// bdr-trigger-leads: feeds the "Trigger leads" tab on the BDR tracker (bdr.html).
// A trigger lead = a HubSpot contact carrying Contact. Trigger Lead Source (contact_trigger_lead_source); the tier is
// Contact. Trigger Lead Tier (High Intent / Low Intent). Same marker the RevOps list "Trigger Leads (RevOps)" and the two
// per-BDR "Trigger Leads" lists are built on (HubSpot lists 20564 / 20567 / 20568), so this tab and those lists agree.
// Read-only against HubSpot. Writes nothing anywhere.
//   GET /leads   {ok, leads:[...], counts, refreshedAt}   any signed-in roster member (same as rtb-deal-leads)
// Per lead: person (name, title, best phone), company (name, domain, HubSpot ids), source + tier, owner (Brandon / Issa),
// last contacted, and the company's trigger opener when one is set. Contacts with exclude1 = True are left out, like the lists.
// No email is returned: BDRs call from HubSpot / Nooks. verify_jwt=false: own auth, same as rtb-deal-leads
// (jf-sso session token, sso_roster re-read on every call). Result cached for 2 minutes per function instance.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HS_TOKEN = Deno.env.get("Revops CRM Hygiene") ?? Deno.env.get("HUBSPOT_TOKEN") ?? "";
const HS = "https://api.hubapi.com";
const CACHE_MS = 2 * 60 * 1000;
const MAX_PAGES = 10;                       // 100 per page: 1,000 trigger leads is far above what is tagged today
const BDR_OWNERS: Record<string, string> = { "93657006": "Issa Hattar", "186687854": "Brandon Cameron" };

const ORIGIN_OK = [/^https?:\/\/localhost(:\d+)?$/, /^https:\/\/revops-tracker\.github\.io$/, /^https:\/\/([a-z0-9-]+\.)*jumpfactor\.(net|co)$/];
function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  const h: Record<string, string> = { "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Max-Age": "600", "Vary": "Origin" };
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
async function rest(path: string) {
  const res = await fetch(SUPABASE_URL + "/rest/v1/" + path, { headers: { apikey: SRK, Authorization: "Bearer " + SRK } });
  const text = await res.text();
  if (!res.ok) throw new Error("db " + res.status + ": " + text);
  return text ? JSON.parse(text) : null;
}
async function person(req: Request) {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer (.+)$/);
  const p = m ? await verify(m[1]) : null;
  if (!p) return null;
  const r = (await rest("sso_roster?select=email,role,access&email=eq." + encodeURIComponent(String(p.email).toLowerCase())))?.[0];
  return r ? { email: r.email as string } : null;
}

async function hs(path: string, body: unknown) {
  const res = await fetch(HS + path, { method: "POST", headers: { Authorization: "Bearer " + HS_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const t = await res.text();
  if (!res.ok && res.status !== 207) throw new Error("HubSpot " + res.status + " " + path + ": " + t.slice(0, 200));
  return t ? JSON.parse(t) : {};
}
const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const clean = (v: unknown) => { const s = String(v ?? "").trim(); return s === "" ? null : s; };
const isoOrNull = (v: unknown) => { const s = clean(v); if (!s) return null; const t = /^\d{12,}$/.test(s) ? +s : Date.parse(s); return isNaN(t) ? null : new Date(t).toISOString(); };

const CONTACT_PROPS = ["firstname", "lastname", "jobtitle", "company", "hubspot_owner_id", "contact_trigger_lead_source", "contact_trigger_lead_tier",
  "notes_last_contacted", "phone", "mobilephone", "exclude1", "createdate"];
const COMPANY_PROPS = ["name", "domain", "trigger_source", "trigger_opener", "trigger_priority"];

async function build() {
  if (!HS_TOKEN) throw new Error("HubSpot token is not configured");
  const contacts: any[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await hs("/crm/v3/objects/contacts/search", {
      filterGroups: [{ filters: [{ propertyName: "contact_trigger_lead_source", operator: "HAS_PROPERTY" }] }],
      properties: CONTACT_PROPS, limit: 100, ...(after ? { after } : {}),
    });
    contacts.push(...(r.results ?? []));
    after = r.paging?.next?.after;
    if (!after) break;
  }
  const mine = contacts.filter((c) => BDR_OWNERS[String(c.properties?.hubspot_owner_id ?? "")] && String(c.properties?.exclude1 ?? "").toLowerCase() !== "true");

  // contact -> company (first associated company)
  const coOf = new Map<string, string>();
  for (const part of chunks(mine.map((c) => ({ id: String(c.id) })), 100)) {
    const r = await hs("/crm/v4/associations/contacts/companies/batch/read", { inputs: part });
    for (const x of r.results ?? []) { const to = x.to?.[0]?.toObjectId; if (to != null) coOf.set(String(x.from?.id), String(to)); }
  }
  const companies = new Map<string, any>();
  for (const part of chunks([...new Set(coOf.values())].map((id) => ({ id })), 100)) {
    const r = await hs("/crm/v3/objects/companies/batch/read", { properties: COMPANY_PROPS, inputs: part });
    for (const x of r.results ?? []) companies.set(String(x.id), x.properties ?? {});
  }

  const leads = mine.map((c) => {
    const p = c.properties ?? {};
    const coId = coOf.get(String(c.id)) ?? null;
    const co = coId ? companies.get(coId) ?? {} : {};
    const name = [clean(p.firstname), clean(p.lastname)].filter(Boolean).join(" ") || "Unnamed";
    return {
      contact_id: String(c.id), name, title: clean(p.jobtitle),
      company_id: coId, company_name: clean(co.name) ?? clean(p.company), domain: clean(co.domain),
      owner_id: String(p.hubspot_owner_id), owner_name: BDR_OWNERS[String(p.hubspot_owner_id)],
      source: clean(p.contact_trigger_lead_source), tier: clean(p.contact_trigger_lead_tier),
      phone: clean(p.mobilephone) ?? clean(p.phone),
      last_contacted: isoOrNull(p.notes_last_contacted), added: isoOrNull(p.createdate),
      opener: clean(co.trigger_opener), company_trigger_source: clean(co.trigger_source),
    };
  });
  return { leads, refreshedAt: new Date().toISOString() };
}

let cache: { at: number; data: Awaited<ReturnType<typeof build>> } | null = null;
let inflight: Promise<Awaited<ReturnType<typeof build>>> | null = null;
async function leads() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  inflight ??= build().then((d) => { cache = { at: Date.now(), data: d }; return d; }).finally(() => { inflight = null; });
  try { return await inflight; } catch (e) { if (cache) return cache.data; throw e; }   // HubSpot hiccup: serve the last good copy
}

Deno.serve(async (req: Request): Promise<Response> => {
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    const sub = new URL(req.url).pathname.replace(/^.*?\/bdr-trigger-leads/, "").replace(/\/+$/, "") || "/";
    if (!(await person(req))) return json(req, { ok: false, error: "not signed in" }, 401);
    if (sub === "/leads" && req.method === "GET") {
      const d = await leads();
      const high = d.leads.filter((l) => /high/i.test(l.tier ?? "")).length;
      return json(req, { ok: true, leads: d.leads, counts: { total: d.leads.length, high, low: d.leads.length - high }, refreshedAt: d.refreshedAt });
    }
    return json(req, { ok: false, error: "not found" }, 404);
  } catch (e) {
    console.error("bdr-trigger-leads", e);
    return json(req, { ok: false, error: "server error" }, 500);
  }
});
