-- 12-01 (Vianney: "worked doesn't mean rebooked"): no "worked" exit. Each lead carries the panel BDR's call attempts / connects
-- since the hit, and when + why it left the list (booked, stage moved, final call outcome) for the "Done this week" count.
alter table public.rtb_deal_leads
  add column if not exists attempts int,
  add column if not exists connects int,
  add column if not exists last_attempt_at timestamptz,
  add column if not exists last_outcome text,
  add column if not exists done_at timestamptz,
  add column if not exists done_reason text;
