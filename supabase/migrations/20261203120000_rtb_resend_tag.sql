-- 12-03 (Vianney: "can this now be properly read in our github revops l10? we need this to be identifiable easily").
-- 148 November MSP hits lost to the pre-11-24 bridge bugs were re-sent to Step 1 on Dec 3 (REVERT row 42), so they
-- were logged as Dec 3 hits. rtb_resend lists them with their original November hit day; rtb_l10_payload emits
-- 'resend' so the RevOps L10 report counts them back in November, tagged "re-sent Dec 3", and not as December hits.
-- Revert: drop table rtb_resend and re-run 20261202090000_rtb_cross_seed_fold_in.sql (REVERT row 43).

create table if not exists public.rtb_resend (
  domain     text not null,
  site       text not null,                 -- jf | cst (site of the original product hit)
  orig_d     date not null,                 -- latest November product hit day (Toronto) for the company
  resent_on  date not null,                 -- event_date the re-send was logged under
  sent_from  timestamptz not null,          -- re-send run window: received_at inside it = the re-send, not a new visit
  sent_to    timestamptz not null,
  batch      text not null,
  primary key (domain, batch)
);
alter table public.rtb_resend enable row level security;

-- Rows (148 companies, batch 'nov-2026-missed') were seeded separately; the domain list is kept out of this public repo.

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
               select bk.booked_at, f.domain from bk join rtb_company_flag f on f.co_domain = bk.dom and f.domain <> bk.dom) b),
    -- 12-03: hits re-sent later (rtb_resend): [logged day, domain, original hit day, site, window from, window to, batch]
    'resend', (select coalesce(jsonb_agg(jsonb_build_array(resent_on, domain, orig_d, site, sent_from, sent_to, batch) order by orig_d), '[]')
               from rtb_resend where resent_on >= since)
  );
$function$;
