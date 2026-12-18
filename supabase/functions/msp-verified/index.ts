// msp-verified: how many HubSpot companies sit in each state of the Company. Verified MSP property
// (company_verified_msp): TVL Verified, MSP Verified, To Do. Read only; nothing here writes to HubSpot.
// MSP Verified (total) = every domain in the Supabase "Confirmed MSPs" table, plus every HubSpot company tagged
// TVL Verified / MSP Verified that is not already in that table (anything TVL'd is also MSP verified).
// verify_jwt=false: own auth, same as rtb-deal-leads (jf-sso session token, sso_roster re-read on every call).
//   GET /summary   {ok, counts:{tvl_verified, msp_verified, to_do}, total, msp_verified_total, confirmed_table, hub_in_confirmed, asOf}
//                  any signed-in roster member.
// Cached for 30 minutes per function instance (the union walks every verified HubSpot company); ?fresh=1 skips the cache.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HS_TOKEN = Deno.env.get("Revops CRM Hygiene") ?? Deno.env.get("HUBSPOT_TOKEN") ?? "";
const HS = "https://api.hubapi.com";
const PROP = "company_verified_msp";
const STATES: Array<[string, string]> = [["tvl_verified", "TVL Verified"], ["msp_verified", "MSP Verified"], ["to_do", "To Do"]];
const CACHE_MS = 30 * 60 * 1000;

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
async function rpc(fn: string, args: unknown) {
  const res = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + fn, {
    method: "POST", headers: { apikey: SRK, Authorization: "Bearer " + SRK, "Content-Type": "application/json" }, body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error("rpc " + fn + " " + res.status + ": " + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}
async function signedIn(req: Request) {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer (.+)$/);
  const p = m ? await verify(m[1]) : null;
  if (!p) return false;
  const r = (await rest("sso_roster?select=email&email=eq." + encodeURIComponent(String(p.email).toLowerCase())))?.[0];
  return !!r;
}

async function countState(value: string): Promise<number> {
  const res = await fetch(HS + "/crm/v3/objects/companies/search", {
    method: "POST", headers: { Authorization: "Bearer " + HS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ filterGroups: [{ filters: [{ propertyName: PROP, operator: "EQ", value }] }], limit: 1, properties: ["name"] }),
  });
  if (!res.ok) throw new Error("HubSpot " + res.status + ": " + (await res.text()).slice(0, 200));
  return Number((await res.json()).total ?? 0);
}

// Every HubSpot company tagged TVL Verified or MSP Verified, domains only. Pages by hs_object_id because search caps at 10,000 results.
async function verifiedDomains(): Promise<string[]> {
  const out: string[] = [];
  let last = "0";
  for (let page = 0; page < 200; page++) {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetch(HS + "/crm/v3/objects/companies/search", {
        method: "POST", headers: { Authorization: "Bearer " + HS_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({
          filterGroups: [{ filters: [{ propertyName: PROP, operator: "IN", values: ["TVL Verified", "MSP Verified"] }, { propertyName: "hs_object_id", operator: "GT", value: last }] }],
          sorts: [{ propertyName: "hs_object_id", direction: "ASCENDING" }], limit: 200, properties: ["domain"],
        }),
      });
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
    }
    if (!res || !res.ok) throw new Error("HubSpot " + (res?.status ?? "?") + ": " + ((await res?.text()) ?? "").slice(0, 200));
    const rows: Array<{ id: string; properties: { domain?: string | null } }> = (await res.json()).results ?? [];
    for (const r of rows) { const d = (r.properties?.domain ?? "").trim(); if (d) out.push(d); }
    if (rows.length < 200) break;
    last = rows[rows.length - 1].id;
  }
  return out;
}

let cache: { at: number; body: Record<string, unknown> } | null = null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  try {
    if (!(await signedIn(req))) return json(req, { ok: false, error: "not signed in" }, 401);
    const url = new URL(req.url);
    const sub = url.pathname.replace(/^.*?\/msp-verified/, "") || "/";
    if (sub === "/summary" && req.method === "GET") {
      if (!HS_TOKEN) return json(req, { ok: false, error: "HubSpot token is not configured" }, 500);
      if (cache && Date.now() - cache.at < CACHE_MS && url.searchParams.get("fresh") !== "1") return json(req, cache.body);
      const vals = await Promise.all(STATES.map(([, v]) => countState(v)));
      const counts: Record<string, number> = {};
      STATES.forEach(([k], i) => { counts[k] = vals[i]; });
      const hubVerified = (counts.tvl_verified ?? 0) + (counts.msp_verified ?? 0);
      // The union is best effort: if it fails the card falls back to the HubSpot-tagged counts instead of erroring.
      let mspTotal = hubVerified, confirmed = 0, inConfirmed = 0, unionError: string | null = null;
      try {
        const u = await rpc("msp_verified_union", { tvl_domains: await verifiedDomains() });
        confirmed = Number(u.confirmed); inConfirmed = Number(u.hub_in_confirmed);
        // HubSpot-verified companies already in the Confirmed MSPs table are not counted twice; ones with no domain count as extra.
        mspTotal = confirmed + Math.max(0, hubVerified - inConfirmed);
      } catch (e) { unionError = String((e as Error).message ?? e); }
      const body = {
        ok: true, counts, total: vals.reduce((a, b) => a + b, 0), msp_verified_total: mspTotal,
        confirmed_table: confirmed, hub_in_confirmed: inConfirmed, union_error: unionError, asOf: new Date().toISOString(),
      };
      if (!unionError) cache = { at: Date.now(), body };
      return json(req, body);
    }
    return json(req, { ok: false, error: "not found" }, 404);
  } catch (e) {
    return json(req, { ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});
