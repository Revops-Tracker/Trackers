-- One-off replay of CST engine hits dropped by the ICP Title Gate crash (2026-11-24 -> 2026-12-03 11:35 UTC).
-- Every email hit that reached gate 1 crashed ("No path back to referenced node"), so the company was never stamped CST,
-- round-robined or queued for TVL. n8n "CST RTB — replay dropped hits (one-off 12-03)" re-posts the latest hit per domain
-- (rebuilt from "CST Daily Unique RTB Hits") to the engine webhook it first came in on, one every 4 s, and logs it here.
-- The engine writes a new Daily Unique row dated the replay day; those rows are removed afterwards (domains whose
-- original hit was the replay day keep theirs), so the report and SLA trackers keep the original hit dates.
create table if not exists public.cst_replay_log (
  id       bigserial primary key,
  run      text not null,
  domain   text not null,
  orig_d   date not null,
  src      text,
  intent   text,
  hook     text,
  sent_at  timestamptz not null default now(),
  http     int
);
create index if not exists cst_replay_log_run on public.cst_replay_log (run, domain);
alter table public.cst_replay_log enable row level security;
revoke all on public.cst_replay_log from anon, authenticated;
grant select, insert, update on public.cst_replay_log to service_role;
grant usage, select on sequence public.cst_replay_log_id_seq to service_role;

-- After the replay: remove the Daily Unique rows the engine wrote on the replay day (and any cst_hit_stage rows the feed stamped
-- for them), and move the replay's exclusion rows back to the original hit day. Domains whose original hit was the replay day
-- keep their row (the replay re-created that day's hit). Called by the replay workflow 3 min after its last batch.
create or replace function public.cst_replay_cleanup(p_run text)
 returns jsonb language sql volatile security definer set search_path to 'public'
as $function$
  with l as (
    select domain, orig_d, sent_at, (sent_at at time zone 'America/New_York')::date rd
    from cst_replay_log where run = p_run
  ),
  del as (
    delete from "CST Daily Unique RTB Hits" h using l
    where lower(trim(h."Company Domain")) = l.domain and h."Date" = l.rd and l.orig_d <> l.rd
      and h."Timestamp" ~ '^\d{4}-\d{2}-\d{2}T' and h."Timestamp"::timestamptz >= '2026-12-03 11:35:00+00'
    returning 1
  ),
  st as (
    delete from cst_hit_stage s using l where s.domain = l.domain and s.hit_date = l.rd and l.orig_d <> l.rd returning 1
  ),
  ex as (
    update cst_engine_exclusions e set d = l.orig_d from l
    where lower(e.domain) = l.domain and e.d = l.rd and l.orig_d <> l.rd and e.at >= '2026-12-03 11:35:00+00'
    returning 1
  )
  select jsonb_build_object('daily_unique_deleted', (select count(*) from del), 'stage_deleted', (select count(*) from st),
    'exclusions_redated', (select count(*) from ex));
$function$;
revoke all on function public.cst_replay_cleanup(text) from public, anon, authenticated;
grant execute on function public.cst_replay_cleanup(text) to service_role;
