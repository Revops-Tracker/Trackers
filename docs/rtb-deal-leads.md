# RTB deal-stage leads (function `rtb-deal-leads`)

BDR tracker panel + "Missed RTB hits" section on the RevOps L10 Review Panel. Supabase project `ottvswkgqohurzilfafu`.
Source: `supabase/functions/rtb-deal-leads/index.ts`. Migration: `supabase/migrations/20261201120000_rtb_deal_leads.sql`.

- Basis: the stage a company was in on the RTB hit day (`rtb_hit_stage.stage` = missed_deal, stale_deal, reengage_deal), JF side only, since Aug 17.
  `rtb_deal_candidates()` returns one row per deal.
- Each refresh reads the deals from HubSpot: closed deals drop out, deals owned by a non-BDR are kept out, a touch after the hit marks it Worked.
- Contacts: the company's contacts whose job title fits the JF TVL ICP (tiers 1-3 of the tvl-linkedin-verification skill, matched by pattern, `icpTier`).
  Contacts flagged Contact.RTB Bad Contact are skipped.
- A company with no ICP-title contact is filed once on the Review Panel as `item_type = missed_rtb` (`lead_key = missed:<deal id>`).
  The panel offers Handled only (tick, no HubSpot write).
- Routes: `GET /leads` (any roster member; refreshes in the background when the snapshot is older than 3 hours),
  `POST /refresh` (admin / revops, or `X-JF-Bot-Key`).
- HubSpot is read-only here (deals, associations, contacts, companies).
