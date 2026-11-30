-- RTB deal-stage leads: BDR panel snapshot + "Missed RTB hits" section on the RTB Review Panel.
-- Basis = the stage the company was in on the RTB hit day (public.rtb_hit_stage): missed_deal, stale_deal, reengage_deal.
-- Nothing here writes to HubSpot.

-- 1. snapshot of those deals, refreshed by the rtb-deal-leads edge function
create table if not exists public.rtb_deal_leads (
  deal_id text primary key,
  company_id text,
  domain text,
  company_name text,
  deal_name text,
  bucket text not null,                 -- missed_deal | stale_deal | reengage_deal (stage on the hit day)
  first_hit date,
  last_hit date,
  hits int not null default 1,
  deal_stage text,                      -- current HubSpot stage id
  deal_stage_label text,
  owner_id text,
  owner_name text,
  last_contacted date,
  touch_at timestamptz,                 -- first touch after the hit (rtb_hit_stage)
  touch_type text,
  touch_by text,
  state text not null,                  -- open | worked | closed | other_owner
  contacts jsonb not null default '[]'::jsonb,   -- ICP-title contacts: [{id,name,title,tier}]
  refreshed_at timestamptz not null default now()
);
alter table public.rtb_deal_leads enable row level security;
revoke all on table public.rtb_deal_leads from anon, authenticated;

-- 2. one row per deal that came in on a hit while in a deal stage (JF side; CST-only hits are left out)
create or replace function public.rtb_deal_candidates(p_since date default '2026-08-17')
returns table(deal_id text, company_id text, domain text, bucket text, first_hit date, last_hit date, hits bigint,
              touch_at timestamptz, touch_type text, touch_by text)
language sql stable security definer set search_path = public as $$
  with h as (
    select s.*, row_number() over (partition by s.deal_id order by s.hit_date desc) rn
    from rtb_hit_stage s
    where s.hit_date >= p_since
      and s.stage in ('missed_deal','stale_deal','reengage_deal')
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

-- 3. new Review Panel item type: missed_rtb (a deal-stage RTB hit with no ICP-title contact on the company)
alter table public.bad_data_review drop constraint if exists bad_data_review_item_type_check;
alter table public.bad_data_review
  add constraint bad_data_review_item_type_check
  check (item_type = any (array['bad_data'::text, 'medium_confidence'::text, 'rule_question'::text, 'missed_rtb'::text]));

alter table public.bad_data_review drop constraint if exists bad_data_review_type_status_check;
alter table public.bad_data_review
  add constraint bad_data_review_type_status_check
  check (
    (
      item_type = any (array['bad_data'::text, 'medium_confidence'::text, 'missed_rtb'::text])
      and status = any (array['pending'::text, 'ticked'::text, 'crossed'::text])
      and answer is null
    )
    or (
      item_type = 'rule_question'::text
      and (
        (status = 'pending'::text and answer is null)
        or (status = 'answered'::text and answer is not null and btrim(answer) <> '')
      )
    )
  );

-- the check that bad_data rows have a contact only covers bad_data, so missed_rtb rows (company only) are fine
create unique index if not exists bad_data_review_pending_missed_uq
  on public.bad_data_review (lead_key)
  where status = 'pending' and item_type = 'missed_rtb' and lead_key is not null;
