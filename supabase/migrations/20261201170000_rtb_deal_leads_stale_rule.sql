-- 12-01 (Vianney): the panel decides live vs stale itself (stage changed within 45 days of the hit = live, AE only),
-- so live_deal hits are candidates too (an old "live" hit by the previous disco/touch rule can be stale under the new one).
-- New column ae_name: the AE a BDR should talk to before calling a stalled deal.
alter table public.rtb_deal_leads add column if not exists ae_name text;

create or replace function public.rtb_deal_candidates(p_since date default '2026-08-17')
returns table(deal_id text, company_id text, domain text, bucket text, first_hit date, last_hit date, hits bigint,
              touch_at timestamptz, touch_type text, touch_by text)
language sql stable security definer set search_path = public as $$
  with h as (
    select s.*, row_number() over (partition by s.deal_id order by s.hit_date desc) rn
    from rtb_hit_stage s
    where s.hit_date >= p_since
      and s.stage in ('missed_deal','stale_deal','reengage_deal','live_deal')
      and s.deal_id is not null
      and (not exists (select 1 from rtb_funnel_events f where f.domain = s.domain and f.event_date = s.hit_date)
           or exists (select 1 from rtb_funnel_events f where f.domain = s.domain and f.event_date = s.hit_date and f.stream not ilike 'cst%'))
  ), t as (
    select distinct on (deal_id) deal_id, touch_at, touch_type, touch_by from rtb_hit_stage
    where hit_date >= p_since and touch_at is not null order by deal_id, touch_at
  )
  select h.deal_id, max(h.company_id), (array_agg(h.domain order by h.hit_date desc))[1],
         (array_agg(h.stage order by h.hit_date desc))[1], min(h.hit_date), max(h.hit_date), count(*),
         max(t.touch_at), max(t.touch_type), max(t.touch_by)
  from h left join t on t.deal_id = h.deal_id
  group by h.deal_id;
$$;
revoke all on function public.rtb_deal_candidates(date) from public, anon, authenticated;
