-- Used by the msp-verified edge function: how many HubSpot-verified companies are already in "Confirmed MSPs".
create or replace function public.msp_verified_union(tvl_domains text[])
returns jsonb
language sql
stable
set search_path = public
as $$
  with c as (
    select distinct regexp_replace(regexp_replace(lower(trim("Company Domain")), '^(https?://)?(www\.)?', ''), '/.*$', '') as d
    from public."Confirmed MSPs"
    where trim(coalesce("Company Domain", '')) <> ''
  ), t as (
    select regexp_replace(regexp_replace(lower(trim(x)), '^(https?://)?(www\.)?', ''), '/.*$', '') as d
    from unnest(tvl_domains) as x
    where trim(coalesce(x, '')) <> ''
  )
  select jsonb_build_object(
    'confirmed', (select count(*) from c),
    'hub_with_domain', (select count(*) from t),
    'hub_in_confirmed', (select count(*) from t join c using (d))
  )
$$;

revoke all on function public.msp_verified_union(text[]) from public, anon, authenticated;
grant execute on function public.msp_verified_union(text[]) to service_role;
