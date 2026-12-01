-- 12-01 (Vianney: "make it 60 days here for this one and then 'live' going forwards"): lost / Long Term Pipeline deal hits
-- no longer age out after 30 days. Fixed start 2026-10-02 (60 days back on 12-01); every hit after that stays on the panel
-- until booked / stage moved / closed / final call outcome / snoozed. No-deal hits are dropped by the edge function (7-day list).
create or replace function public.rtb_deal_candidates(p_since date default '2026-08-17')
returns table(deal_id text, company_id text, domain text, bucket text, first_hit date, last_hit date, hits bigint,
              touch_at timestamptz, touch_type text, touch_by text, bdr_id text)
language sql stable security definer set search_path = public as $$
  with s0 as (
    select s.*, coalesce(s.deal_id, 'co:' || s.company_id) as lead_key from rtb_hit_stage s
    where s.hit_date >= p_since and s.company_id is not null
      and (s.stage in ('missed_deal','stale_deal','reengage_deal','live_deal')
           or (s.stage in ('lost_deal','long_term') and s.hit_date >= date '2026-10-02')
           or (s.stage in ('net_new','crm_no_deal') and s.hit_date >= (now() at time zone 'America/Toronto')::date - 30))
  ), h as (
    select s.* from s0 s
    where (not exists (select 1 from rtb_funnel_events f where f.domain = s.domain and f.event_date = s.hit_date)
           or exists (select 1 from rtb_funnel_events f where f.domain = s.domain and f.event_date = s.hit_date and f.stream not ilike 'cst%'))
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
$$;
revoke all on function public.rtb_deal_candidates(date) from public, anon, authenticated;
