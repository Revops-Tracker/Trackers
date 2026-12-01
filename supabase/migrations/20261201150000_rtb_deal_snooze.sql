-- RTB deal-stage leads: BDR snooze (12-01, Vianney). A BDR hides a deal from the calling list for N days
-- (e.g. "don't call me back until January"). When the snooze ends the deal comes back as "to work" unless it was
-- touched, booked, moved or closed since. Kept apart from rtb_deal_leads because that snapshot is rebuilt on every refresh.
create table if not exists public.rtb_deal_snooze (
  deal_id text primary key,
  snoozed_until date not null,
  reason text,
  snoozed_by text not null,
  snoozed_at timestamptz not null default now()
);
alter table public.rtb_deal_snooze enable row level security;
revoke all on table public.rtb_deal_snooze from anon, authenticated;
