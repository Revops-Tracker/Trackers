-- 12-03 (Vianney: "build the same thing for CST so we have oversight from there, straight CST traffic and JF cross-seeds").
-- The CST side of the RTB L10 reporting, built like the JF one but fully separate (nothing JF reads changes):
--   cst_hit_stage   one row per CST engine hit (company-day in "CST Daily Unique RTB Hits": CST-site keepers + JF cross-seeds):
--                   where the company stood in the CST Service pipeline on the hit day, the first rep touch after the hit,
--                   and the first soft FTA / client meeting booked after it. Stamped daily by n8n "CST L10 feed".
--   cst_l10_todo    hits the feed should (re)check.        cst_hit_save   the feed writes its results back.
--   cst_l10_payload the report payload (lb-auto GET /cst), read by the RevOps L10 "CST RTB report" tab.
-- Revert: drop function cst_l10_payload, cst_hit_save, cst_l10_todo; drop table cst_hit_stage (REVERT row 44).

create table if not exists public.cst_hit_stage (
  domain       text not null,
  hit_date     date not null,
  company_id   text,                 -- HubSpot company (domain match, else the company most contacts at the domain belong to)
  bl           text,                 -- company business_line when first found (JF / CST / JF - CST Offer)
  stage        text,                 -- CST pipeline on the hit day: cst_open_intro | cst_open_client | cst_won | cst_closed |
                                     -- cst_longterm | crm_no_deal | net_new | error   (set once, never overwritten)
  deal_id      text,
  deal_stage   text,
  checked_at   timestamptz,
  touch_at     timestamptz,          -- first call (any attempt), outgoing email or meeting on the company after the hit
  touch_type   text,
  touch_by     text,
  intro_at     date,                 -- first soft FTA (intro deal) booked on/after the hit day (cst_booked_date, else create date)
  client_at    date,                 -- first client meeting booked on/after the hit day (cst_client_booked_date, else create date)
  booked_deal  text,
  touch_checked_at timestamptz,
  primary key (domain, hit_date)
);
alter table public.cst_hit_stage enable row level security;

-- every CST engine hit (company-day), with the time it first reached the engine
create or replace function public.cst_l10_hits(since date)
 returns table(domain text, d date, at timestamptz, srcs text, high boolean, vc boolean, email boolean)
 language sql stable security definer set search_path to 'public'
as $function$
  select lower(regexp_replace(trim(h."Company Domain"), '^www\.', '')) domain, h."Date" d,
    min(case when h."Timestamp" ~ '^\d{4}-\d{2}-\d{2}T' then h."Timestamp"::timestamptz end) at,
    string_agg(distinct coalesce(nullif(h."SRC", ''), 'cst_rtb'), ',') srcs,
    bool_or(h.intent_level = 'high') high, bool_or(coalesce(h.visitor_confirmed, false)) vc,
    bool_or(coalesce(h."Email", '') <> '') email
  from "CST Daily Unique RTB Hits" h
  where h."Date" >= since and coalesce(trim(h."Company Domain"), '') not in ('', 'unknown', 'null')
  group by 1, 2;
$function$;

-- what the feed should look at: never-stamped hits first (newest first), then hits from the last 45 days that are still
-- untouched or not booked, once every 20 hours. Returns the company id once known, so rechecks skip the domain search.
create or replace function public.cst_l10_todo(lim integer default 1500, since date default '2026-10-01')
 returns table(domain text, hit_date date, hit_at timestamptz, company_id text, need_stage boolean)
 language sql stable security definer set search_path to 'public'
as $function$
  select h.domain, h.d, coalesce(h.at, (h.d::text || ' 12:00:00 America/Toronto')::timestamptz), s.company_id, s.stage is null
  from cst_l10_hits(since) h
  left join cst_hit_stage s on s.domain = h.domain and s.hit_date = h.d
  where s.domain is null or s.stage is null or s.stage = 'error'
     or (h.d >= (now() at time zone 'America/Toronto')::date - 45
         and (s.touch_at is null or s.client_at is null)
         and coalesce(s.touch_checked_at, '-infinity') < now() - interval '20 hours')
  order by (s.domain is null) desc, h.d desc
  limit lim;
$function$;

-- feed results: stage / company / deal are written once (first check); touch and bookings are refreshed on every check
create or replace function public.cst_hit_save(rows jsonb)
 returns integer
 language sql security definer set search_path to 'public'
as $function$
  with r as (
    select x ->> 'domain' domain, (x ->> 'hit_date')::date hit_date, nullif(x ->> 'company_id', '') company_id,
      nullif(x ->> 'bl', '') bl, nullif(x ->> 'stage', '') stage, nullif(x ->> 'deal_id', '') deal_id,
      nullif(x ->> 'deal_stage', '') deal_stage, nullif(x ->> 'touch_at', '')::timestamptz touch_at,
      nullif(x ->> 'touch_type', '') touch_type, nullif(x ->> 'touch_by', '') touch_by,
      nullif(x ->> 'intro_at', '')::date intro_at, nullif(x ->> 'client_at', '')::date client_at,
      nullif(x ->> 'booked_deal', '') booked_deal, coalesce((x ->> 'ok')::boolean, true) ok
    from jsonb_array_elements(rows) x
    where coalesce(x ->> 'domain', '') <> '' and (x ->> 'hit_date') ~ '^\d{4}-\d{2}-\d{2}$'
  ), u as (
    insert into cst_hit_stage as s (domain, hit_date, company_id, bl, stage, deal_id, deal_stage, checked_at,
      touch_at, touch_type, touch_by, intro_at, client_at, booked_deal, touch_checked_at)
    select domain, hit_date, company_id, bl, stage, deal_id, deal_stage, now(),
      touch_at, touch_type, touch_by, intro_at, client_at, booked_deal, case when ok then now() end
    from r
    on conflict (domain, hit_date) do update set
      company_id = coalesce(s.company_id, excluded.company_id),
      bl         = coalesce(s.bl, excluded.bl),
      stage      = case when s.stage is null or s.stage = 'error' then excluded.stage else s.stage end,
      deal_id    = case when s.stage is null or s.stage = 'error' then excluded.deal_id else s.deal_id end,
      deal_stage = case when s.stage is null or s.stage = 'error' then excluded.deal_stage else s.deal_stage end,
      checked_at = now(),
      touch_at   = case when excluded.touch_checked_at is null then s.touch_at else coalesce(excluded.touch_at, s.touch_at) end,
      touch_type = case when excluded.touch_checked_at is null then s.touch_type else coalesce(excluded.touch_type, s.touch_type) end,
      touch_by   = case when excluded.touch_checked_at is null then s.touch_by else coalesce(excluded.touch_by, s.touch_by) end,
      intro_at   = coalesce(excluded.intro_at, s.intro_at),
      client_at  = coalesce(excluded.client_at, s.client_at),
      booked_deal = coalesce(excluded.booked_deal, s.booked_deal),
      touch_checked_at = coalesce(excluded.touch_checked_at, s.touch_checked_at)
    returning 1)
  select count(*)::int from u;
$function$;

-- the report payload (lb-auto GET /cst). Set-based joins only: the first version used per-row lookups into CTEs and took 57s
-- (PostgREST times out at ~8s); this one runs in ~0.2s. Always explain (analyze) after changing it.
create or replace function public.cst_l10_payload(since date default '2026-10-01'::date)
 returns jsonb
 language sql stable security definer set search_path to 'public'
as $function$
  with h as materialized (select * from cst_l10_hits(since)),
  -- JF engine received (CST-site MSPs: the product sends those to JF as cross-seeds)
  jr as materialized (
    select distinct replace(lower(domain), 'www.', '') dom, event_date d from rtb_funnel_events
    where stage = 'received' and event_date >= since - 3 and stream ilike 'cst_cross_seed%'
  ),
  -- every company the product team identified that is CST's to work: all CST-site companies (their MSPs go to JF as
  -- cross-seeds, shown separately) + JF-site companies the product scored not MSP (the JF -> CST cross-seed candidates)
  p as materialized (
    select p.d, p.site, p.domain, coalesce(p.sources, p.src, '') srcs, p.msp, p.email, p.seen_before, p.in_leads, p.country
    from rtb_src_hits p where p.d >= since and (p.site = 'cst' or not p.msp)
  ),
  pk as (
    select p.domain, p.d, bool_or(h.domain is not null) reached, bool_or(coalesce(h.srcs like '%jf_cross%', false)) xs
    from p join h on h.domain = p.domain and h.d between p.d - 1 and p.d + 3 group by 1, 2
  ),
  pj as (
    select p.domain, p.d from p join jr on jr.dom = p.domain and jr.d between p.d - 1 and p.d + 3 group by 1, 2
  ),
  -- flags: 1 product MSP, 2 person email, 4 seen before, 8 already a product lead, 16 reached the CST engine (d-1..d+3),
  -- 32 reached it as a JF cross-seed, 64 visitor US/Canada, 128 elsewhere, 256 reached the JF engine as a CST cross-seed
  sr as (
    select p.d, p.site, p.domain, p.srcs,
      (case when p.msp then 1 else 0 end) + (case when p.email then 2 else 0 end) + (case when p.seen_before then 4 else 0 end)
      + (case when p.in_leads then 8 else 0 end) + (case when pk.reached then 16 else 0 end) + (case when pk.xs then 32 else 0 end)
      + (case when p.country = 'na' then 64 when p.country = 'other' then 128 else 0 end)
      + (case when pj.domain is not null then 256 else 0 end) f
    from p left join pk on pk.domain = p.domain and pk.d = p.d left join pj on pj.domain = p.domain and pj.d = p.d
  ),
  tv as (
    select h.domain, h.d, min(e.event_date) tvl_d
    from h join rtb_funnel_events e on replace(lower(e.domain), 'www.', '') = h.domain and e.event_date >= h.d - 1
     and e.stream = 'cst-tvl-digest' and e.stage = 'tvl_added'
    group by 1, 2
  ),
  tq as (
    select distinct on (h.domain, h.d) h.domain, h.d, q.queued_day, q.left_as, q.left_at::date left_d
    from h join rtb_tvl_queue q on lower(q.domain) = h.domain and q.business_line = 'CST' and q.queued_day between h.d - 1 and h.d + 7
    order by h.domain, h.d, q.queued_day
  )
  select jsonb_build_object(
    'since', since,
    -- [day, domain, streams, high intent, visitor confirmed, person email, first time, stage, business line, touch at, touch type,
    --  touched by, soft FTA booked day, client meeting booked day, first TVL-added day, queued day, left the queue as, left day]
    'hits', (select coalesce(jsonb_agg(jsonb_build_array(h.d, h.domain, h.srcs, h.high, h.vc, h.email, h.at,
                 coalesce(s.stage, ''), coalesce(s.bl, ''), s.touch_at, s.touch_type, s.touch_by, s.intro_at, s.client_at,
                 tv.tvl_d, tq.queued_day, tq.left_as, tq.left_d) order by h.d), '[]')
             from h
             left join cst_hit_stage s on s.domain = h.domain and s.hit_date = h.d
             left join tv on tv.domain = h.domain and tv.d = h.d
             left join tq on tq.domain = h.domain and tq.d = h.d),
    'src', (select coalesce(jsonb_agg(jsonb_build_array(d, site, domain, srcs, f) order by d), '[]') from sr)
  );
$function$;

revoke all on function public.cst_l10_hits(date) from public, anon, authenticated;
revoke all on function public.cst_l10_todo(integer, date) from public, anon, authenticated;
revoke all on function public.cst_hit_save(jsonb) from public, anon, authenticated;
revoke all on function public.cst_l10_payload(date) from public, anon, authenticated;
grant execute on function public.cst_l10_hits(date), public.cst_l10_todo(integer, date), public.cst_hit_save(jsonb),
  public.cst_l10_payload(date) to service_role;
