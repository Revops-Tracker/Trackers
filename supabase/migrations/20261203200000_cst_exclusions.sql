-- CST exclusions made explicit (2026-12-03, Vianney: "be specific in what's been excluded ... not that they didn't reach,
-- but that they were actively excluded").
-- 1. cst_engine_exclusions: the CST engine (n8n YEHLHbBzOxln0sYw) writes one row every time it stops a hit on purpose
--    (wrong country, JF client, MSP handed to JF, perm-excluded company, outside 20-500 employees / US-CA, belongs to JF,
--    enrichment timeout, non-ICP title -> no contact). Logged from 2026-12-03.
-- 2. rtb_src_hits.emp + .gate: the daily product sync now records the employee count and the bridge's own routing decision
--    (tchdb48F6TpJ4081) for every company-day, so the report can say why a prospect never reached the engine.

create table if not exists public.cst_engine_exclusions (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  d       date not null default (now() at time zone 'America/Toronto')::date,
  domain  text not null,
  reason  text not null,        -- no_domain | wrong_country | jf_client | msp_to_jf | perm_excluded | size_geo | business_line_jf | enrich_timeout | non_icp_title
  detail  text,
  stream  text                  -- cst_rtb | jf_cross_seed_standard | jf_cross_seed_high
);
create index if not exists cst_engine_exclusions_dd on public.cst_engine_exclusions (domain, d);
alter table public.cst_engine_exclusions enable row level security;
revoke all on public.cst_engine_exclusions from anon, authenticated;
grant select, insert on public.cst_engine_exclusions to service_role;
grant usage, select on sequence public.cst_engine_exclusions_id_seq to service_role;

alter table public.rtb_src_hits add column if not exists emp integer;
-- bridge decision: msp | lead | jf_not_directory | email | fit | no_email_unfit_size | no_email_unfit_geo | no_email_not_buying_page | no_email_client_lp
alter table public.rtb_src_hits add column if not exists gate text;
