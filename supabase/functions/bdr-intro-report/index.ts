// bdr-intro-report: BDR intro calls for the Sales L10 (reporting.html, lb-intro.js). Added 2026-12-10.
// verify_jwt=false: own auth, same as inbound-leads (jf-sso session token; admin role or "reporting" access, re-read from sso_roster).
//   GET /state  {ok, deals:[...], self:[...], refreshedAt}
// deals = every deal in the HubSpot JF BDR Pipeline (940311462), created by n8n eb5OgsGOOKM0uvkp when a call is booked on the
//   BDR calendar. Test deals (name starts "ZZTEST" / "Test (") are left out. Days are Toronto days.
// self  = what BDRs typed on their tracker (bdr_daily_entries.intro_booked, NULL = not filled).
// Read-only against HubSpot and Supabase. Cached 5 minutes per instance.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HS_TOKEN = Deno.env.get("Revops CRM Hygiene") ?? Deno.env.get("HUBSPOT_TOKEN") ?? "";
const PIPELINE = "940311462";
const STAGE: Record<string, string> = {
  "1448429618": "booked", "1448429619": "noshow", "1448429620": "held",
  "1448429621": "ae", "1448429622": "dq", "1448429623": "nurture",
};
const OWNER: Record<string, string> = { "93657006": "Issa", "186687854": "Brandon", "93302456": "Former reps" };
const CACHE_MS = 5 * 60 * 1000;

const cors = (req: Request) => ({
  "Access-Control-Allow-Origin": req.headers.get("origin") ?? "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Vary": "Origin",
});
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
async function allowed(req: Request) {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer (.+)$/);
  const p = m ? await verify(m[1]) : null;
  if (!p) return false;
  const r = (await rest("sso_roster?select=role,access&email=eq." + encodeURIComponent(String(p.email).toLowerCase())))?.[0];
  return !!r && (r.role === "admin" || (r.access ?? []).includes("reporting"));
}

const etDay = (v: unknown) => { const t = Date.parse(String(v ?? "")); return isNaN(t) ? null : new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }); };

async function deals() {
  const out: unknown[] = [];
  let after: string | undefined;
  do {
    const res = await fetch("https://api.hubapi.com/crm/v3/objects/deals/search", {
      method: "POST",
      headers: { Authorization: "Bearer " + HS_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({
        filterGroups: [{ filters: [{ propertyName: "pipeline", operator: "EQ", value: PIPELINE }] }],
        properties: ["dealname", "dealstage", "createdate", "closedate", "hubspot_owner_id", "bdr_intro_call_datetime", "lead_type__outbound_inbound_", "utm_last_touch"],
        sorts: [{ propertyName: "createdate", direction: "ASCENDING" }],
        limit: 200, after,
      }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error("HubSpot " + res.status + ": " + JSON.stringify(j).slice(0, 200));
    for (const d of j.results ?? []) {
      const p = d.properties ?? {};
      const name = String(p.dealname ?? "").replace(/\s*-\s*BDR Intro Call\s*$/i, "");
      if (/^(zztest|test \()/i.test(name)) continue;
      const stage = STAGE[p.dealstage] ?? "other";
      out.push({
        id: String(d.id),
        name: name.length > 90 ? name.slice(0, 87) + "…" : name,
        rep: OWNER[p.hubspot_owner_id] ?? "Other",
        stage,
        booked: etDay(p.createdate),
        call: etDay(p.bdr_intro_call_datetime),
        callAt: p.bdr_intro_call_datetime ?? null,
        moved: stage === "ae" || stage === "dq" ? etDay(p.closedate) : null,
        lead: p.lead_type__outbound_inbound_ ?? "",
        utm: p.utm_last_touch ?? "",
      });
    }
    after = j.paging?.next?.after;
  } while (after);
  return out;
}

let cache: { at: number; body: unknown } | null = null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  try {
    if (!(await allowed(req))) return json(req, { ok: false, error: "Not signed in, or no Sales L10 access" }, 401);
    if (!new URL(req.url).pathname.endsWith("/state")) return json(req, { ok: false, error: "not found" }, 404);
    if (!cache || Date.now() - cache.at > CACHE_MS) {
      const [d, s] = await Promise.all([
        deals(),
        rest("bdr_daily_entries?select=rep,entry_date,intro_booked&intro_booked=not.is.null&order=entry_date"),
      ]);
      cache = { at: Date.now(), body: { ok: true, deals: d, self: (s ?? []).map((r: any) => ({ rep: r.rep, day: r.entry_date, n: r.intro_booked })), refreshedAt: new Date().toISOString() } };
    }
    return json(req, cache.body);
  } catch (e) {
    return json(req, { ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});
