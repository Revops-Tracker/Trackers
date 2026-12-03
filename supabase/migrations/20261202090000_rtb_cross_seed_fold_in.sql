-- 12-02 (Vianney): "treat CST cross seeds in the same way we treat RTB and fold them in so we can see total MSPs etc,
-- at the end of the day those are the hits that are meant to make it through to JF".
-- MSPs seen on cloudsecuretech.com pages reach JF Step 1 as streams cst_cross_seed_standard / cst_cross_seed_high and are
-- routed by JF Step 2 like any RTB hit. Until now three places skipped every stream starting 'cst':
--   rtb_stage_todo      -> the L10 feed never stamped their deal stage (214 MSP hit-days since Aug 17)
--   rtb_deal_candidates -> deal hits that came in only as cross-seeds never reached the BDR "RTB leads" panel
--   rtb_l10_payload     -> contacts added on cross-seed hits were left out of the report's "down" list
-- Only the CST engine's own streams (e.g. cst-tvl-digest) stay excluded.
-- Revert: build/rtb-fixes/REVERT.md row 41 (previous definitions in 20261201220000 / 20261124* migrations and the
-- backup file build/rtb-fixes/fns.before-crossseed.sql).

create or replace function public.rtb_stage_todo(lim integer default 400)
 returns table(domain text, hit_date date)
 language sql stable security definer set search_path to 'public'
as $function$
  select distinct lower(e.domain), e.event_date
  from rtb_funnel_events e
  where e.stage = 'classified' and e.outcome = 'msp'
    and (e.stream not ilike 'cst%' or e.stream ilike 'cst_cross_seed%')
    and e.domain not in ('', 'unknown', 'null')
    and e.event_date < (now() at time zone 'America/Toronto')::date
    and not exists (select 1 from rtb_hit_stage s where s.domain = lower(e.domain) and s.hit_date = e.event_date and s.stage <> 'error')
  order by 2 desc
  limit lim;
$function$;

create or replace function public.rtb_deal_candidates(p_since date default '2026-08-17'::date)
 returns table(deal_id text, company_id text, domain text, bucket text, first_hit date, last_hit date, hits bigint, touch_at timestamp with time zone, touch_type text, touch_by text, bdr_id text)
 language sql stable security definer set search_path to 'public'
as $function$
  with s0 as (
    select s.*, coalesce(s.deal_id, 'co:' || s.company_id) as lead_key from rtb_hit_stage s
    where s.hit_date >= p_since and s.company_id is not null
      and (s.stage in ('missed_deal','stale_deal','reengage_deal','live_deal')
           or (s.stage in ('lost_deal','long_term') and s.hit_date >= date '2026-10-02')
           or (s.stage in ('net_new','crm_no_deal') and s.hit_date >= (now() at time zone 'America/Toronto')::date - 30))
  ), h as (
    -- 12-02: cross-seeds count as JF hits; only hits logged solely by the CST engine's own streams are left out
    select s.* from s0 s
    where (not exists (select 1 from rtb_funnel_events f where f.domain = s.domain and f.event_date = s.hit_date)
           or exists (select 1 from rtb_funnel_events f where f.domain = s.domain and f.event_date = s.hit_date
                      and (f.stream not ilike 'cst%' or f.stream ilike 'cst_cross_seed%')))
  ), t as (
    select distinct on (lead_key) lead_key, touch_at, touch_type, touch_by from s0
    where touch_at is not null order by lead_key, touch_at
  )
  select h.lead_key, max(h.company_id), (array_agg(h.domain order by h.hit_date desc))[1],
         (array_agg(h.stage order by h.hit_date desc))[1], min(h.hit_date), max(h.hit_date), count(*),
         max(t.touch_at), max(t.touch_type), max(t.touch_by),
         (array_agg(h.bdr_id order by h.hit_date desc) filter (where h.bdr_id is not null))[1]
  from h left join t on t.lead_key = h.lead_key
  group by h.lead_key;
$function$;

create or replace function public.rtb_l10_payload(since date default '2026-08-17'::date)
 returns jsonb
 language sql stable security definer set search_path to 'public'
as $function$
  with ev as (
    select lower(domain) dom, event_date d, received_at, stage, coalesce(outcome,'') outcome, stream,
           lower(coalesce((meta #>> '{}')::jsonb ->> 'page', '')) page
    from rtb_funnel_events
    where event_date >= since - 3 and domain not in ('', 'unknown', 'null')
  ), seg as (
    select dom, d, min(received_at) at,
      max(case
        when stream ilike 'cst%' or page like '%cloudsecuretech%' then 2
        when page ~ 'top-[a-z0-9-]*managed-it' then 3
        when page ~ '/(fbrtg-|grtg-|7d|thank-you|danny-test|preview/|book-)|50-leads|gppc' then 4
        when page <> '' then 5
        else 1 end) s,
      bool_or(stream ilike 'cst%') cst
    from ev where stage = 'received' and d >= since group by 1,2
  ), cls as (
    select dom, d,
      case when bool_or(outcome='msp') then 'msp' when bool_or(outcome='client') then 'client'
           when bool_or(outcome in ('non-msp','cached-non-msp')) then 'non' when bool_or(outcome<>'') then 'unclear' else '' end c
    from ev where stage = 'classified' and d >= since group by 1,2
  ), rv as (
    select replace(dom, 'www.', '') dom, d, bit_or(case when stream ilike 'cst%' then 2 else 1 end) k
    from ev where stage = 'received' group by 1,2
  ), sr as (
    select p.d, p.site, p.domain, coalesce(p.sources, p.src, '') srcs,
      (case when p.msp then 1 else 0 end) + (case when p.email then 2 else 0 end) + (case when p.seen_before then 4 else 0 end)
      + (case when p.in_leads then 8 else 0 end) + coalesce(bit_or(r.k), 0) * 16
      + (case when p.country = 'na' then 64 when p.country = 'other' then 128 else 0 end) f
    from rtb_src_hits p
    left join rv r on r.dom = p.domain and r.d between p.d - 1 and p.d + 3
    where p.d >= since
    group by p.d, p.site, p.domain, p.sources, p.src, p.msp, p.email, p.seen_before, p.in_leads, p.country
  ), bk as (
    -- new calls booked (lb_auto_showup), by the deal's company domain; booked from 30 days before the window so
    -- the report can tell "booked during/just before the visit" apart from "booked after the hit"
    select distinct s.booked_at, lower(a.p ->> 'company_domain') dom
    from lb_auto_showup s join lb_auto_deal_attr a on a.deal_id = s.deal_id
    where s.booked_at >= since - 30 and coalesce(a.p ->> 'company_domain', '') <> ''
  )
  select jsonb_build_object(
    'since', since,
    'ga', (select coalesce(jsonb_agg(jsonb_build_array(grain, start, grp, sessions, users) order by start), '[]') from rtb_ga where start >= since - 31),
    'hits', (select coalesce(jsonb_agg(jsonb_build_array(s.d, s.dom, s.s, s.cst, coalesce(c.c,''),
                 coalesce(st.stage, ''), coalesce(q.o, ''), s.at, st.touch_at, st.touch_type, st.touch_by) order by s.d), '[]')
             from seg s left join cls c using (dom, d)
             left join rtb_hit_stage st on st.domain = s.dom and st.hit_date = s.d
             left join lateral (select string_agg(distinct outcome, ',') o from ev x where x.dom = s.dom and x.d = s.d and x.stage = 'tvl_queued') q on true),
    'src', (select coalesce(jsonb_agg(jsonb_build_array(d, site, domain, srcs, f) order by d), '[]') from sr),
    'flags', (select coalesce(jsonb_agg(jsonb_build_array(domain,
                 (case when found then 1 else 0 end) + (case when non_msp then 2 else 0 end) + (case when excluded then 4 else 0 end)
               + (case when rtb_active then 8 else 0 end) + (case when business_line = 'JF' then 16 else 0 end)
               + (case when tvl_due = 'To Do' then 32 else 0 end) + (case when intent in ('standard','high') then 64 else 0 end))), '[]')
             from rtb_company_flag),
    -- 12-02: cross-seed streams count (contacts added on CST-page MSP hits); only the CST engine's own streams are left out
    'down', (select coalesce(jsonb_agg(jsonb_build_array(d, dom, case stage when 'tvl_added' then 't' else 'c' end) order by d), '[]')
             from (select distinct d, dom, stage from ev where d >= since and stage in ('tvl_added','contact_added')
                   and (stream not ilike 'cst%' or stream ilike 'cst_cross_seed%')) z),
    -- new calls booked: [booking day (Toronto), domain, booked_at]. 11-25: also emitted under the hit domain when the hit's
    -- HubSpot company has another domain (contact fallback, e.g. krsit.com -> krsitconsulting.com)
    'books', (select coalesce(jsonb_agg(jsonb_build_array((b.booked_at at time zone 'America/Toronto')::date, b.dom, b.booked_at) order by b.booked_at), '[]') from (
               select booked_at, dom from bk
               union
               select bk.booked_at, f.domain from bk join rtb_company_flag f on f.co_domain = bk.dom and f.domain <> bk.dom) b)
  );
$function$;
