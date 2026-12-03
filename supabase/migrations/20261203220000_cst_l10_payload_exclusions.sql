-- CST RTB report: name exclusions instead of "didn't reach" (2026-12-03).
-- src rows gain [5] gate (the bridge's routing decision, rtb_src_hits.gate) and [6] employee count.
-- New 'excl' array: one row per domain-day-reason the CST engine stopped on purpose (cst_engine_exclusions, logged from 12-03):
--   [day, domain, reason, detail, stream]. Same body as 20261203160000 otherwise.
create or replace function public.cst_l10_payload(since date default '2026-10-01'::date)
 returns jsonb
 language sql stable security definer set search_path to 'public'
as $function$
  with h as materialized (select * from cst_l10_hits(since)),
  jr as materialized (
    select distinct replace(lower(domain), 'www.', '') dom, event_date d from rtb_funnel_events
    where stage = 'received' and event_date >= since - 3 and stream ilike 'cst_cross_seed%'
  ),
  p as materialized (
    select p.d, p.site, p.domain, coalesce(p.sources, p.src, '') srcs, p.msp, p.email, p.seen_before, p.in_leads, p.country,
      p.gate, p.emp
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
      + (case when pj.domain is not null then 256 else 0 end) f,
      p.gate, p.emp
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
  ),
  ex as (
    select distinct on (d, lower(domain), reason) d, lower(regexp_replace(trim(domain), '^www\.', '')) domain, reason, detail, stream
    from cst_engine_exclusions where d >= since
    order by d, lower(domain), reason, at
  )
  select jsonb_build_object(
    'since', since,
    'hits', (select coalesce(jsonb_agg(jsonb_build_array(h.d, h.domain, h.srcs, h.high, h.vc, h.email, h.at,
                 coalesce(s.stage, ''), coalesce(s.bl, ''), s.touch_at, s.touch_type, s.touch_by, s.intro_at, s.client_at,
                 tv.tvl_d, tq.queued_day, tq.left_as, tq.left_d) order by h.d), '[]')
             from h
             left join cst_hit_stage s on s.domain = h.domain and s.hit_date = h.d
             left join tv on tv.domain = h.domain and tv.d = h.d
             left join tq on tq.domain = h.domain and tq.d = h.d),
    -- [day, site, domain, streams, flags, bridge gate, employees]
    'src', (select coalesce(jsonb_agg(jsonb_build_array(d, site, domain, srcs, f, gate, emp) order by d), '[]') from sr),
    -- [day, domain, reason, detail, stream]
    'excl', (select coalesce(jsonb_agg(jsonb_build_array(d, domain, reason, detail, stream) order by d), '[]') from ex)
  );
$function$;

revoke all on function public.cst_l10_payload(date) from public, anon, authenticated;
grant execute on function public.cst_l10_payload(date) to service_role;
