-- 12-01 (Vianney): "Un-DQ this deal" button on the RTB excluded (DQ) DM. Step 2 stores the hit payload here when a hit is
-- excluded as DQ; the button carries the row id. The handler moves the deal DQ -> Closed Lost and re-runs Step 2 with the
-- stored payload (flag _undq_rerun), which then routes by age: lost > 6 months = normal RTB lead, else lost-deal re-engagement.
create table if not exists public.rtb_undq_requests (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  domain text,
  company_id text,
  deal_id text not null,
  payload jsonb not null,
  status text not null default 'pending',   -- pending | undone | failed
  clicked_by text,
  clicked_at timestamptz,
  result text
);
alter table public.rtb_undq_requests enable row level security;
revoke all on table public.rtb_undq_requests from anon, authenticated;
