# Grok Bot progress API (RevOps L10 "Grok Bot" tab; function `grokbot-progress`)

Grok Bot reports its own progress here. The **Grok Bot** tab on RevOps L10 (`revops.html`, next to Review Panel) shows it, in four sections:

1. **Live fishing queues**: the four HubSpot-list queues, always shown as cards (JF CST directory, list 20546 · CST RTB leads, 20301 · JF RTB hits, 20129 · CST TOFU/BOFU hits, 20384), each linking to its list. A queue with no report yet shows "Not reported yet". Backlogs tagged with a queue add a "Backlog left" strip to its card.
2. **Currently being worked**: jobs with `kind: current`.
3. **Backlogs**: jobs with `kind: backlog`, each tagged "Left in <queue>" when it carries a `queue`.
4. **Cold leads**: jobs with `kind: cold`, used when Claude credits are out.

Each job is a progress bar with a status, a "now working on" line, rate and ETA, and there is a recent-activity feed. Progress bars come only from what the bots report. The one thing read from HubSpot is the live size of the four queue lists, shown on each queue card as "In HubSpot list now" (companies) and in the "In HubSpot queues" tile. That read is read-only, cached 10 minutes in `public.grokbot_list_sizes` (migration `20261205c_grokbot_list_sizes.sql`), and uses the same HubSpot token as the hygiene and bad-data-review functions. Lists 20301, 20129 and 20384 are company lists (their size is the company count). List 20546 (JF CST Directory) is a contact list, so it is counted as the distinct companies of its contacts. `POST /bot/lists-refresh` forces a re-read.

Supabase project `ottvswkgqohurzilfafu`, edge function **`grokbot-progress`** (verify_jwt=false, own auth, same pattern as `bad-data-review`).
Source: `tracker-sso-app/supabase/grokbot-progress/index.ts`. Migration: `tracker-sso-app/supabase/migrations/20261205_grokbot_progress.sql`.

**Base URL:** `https://ottvswkgqohurzilfafu.supabase.co/functions/v1/grokbot-progress`

## Auth

- **Bots:** header `X-JF-Bot-Key: <key>`. Only the SHA-256 is stored (`public.grokbot_bot_keys`, label `grok-bot`). The key value is in `JF-Claude-Code-Handoff/grokbot-progress-key.txt` (local file, never commit, never put in page JS). Revoke: `update grokbot_bot_keys set revoked_at = now() where label = 'grok-bot'`. Add a key per instance by inserting another sha256.
- **People (the tab):** `Authorization: Bearer <jf_token>`, role admin or `revops` access, same as the rest of the page. `role = view` can read, not hide jobs.

## What a bot sends: `POST /bot/report`

One job object, or `{ "jobs": [ ... ] }` (max 50). Only `job_key` is required. The first report for a `job_key` creates the job; later reports update it. Send it as often as is cheap: after each company, or every few.

```json
{
  "job_key": "cst-rtb-leads",
  "title": "CST RTB leads",
  "team": "cst",
  "kind": "queue",
  "queue": "cst-rtb-leads",
  "total": 40,
  "add_done": 1,
  "current": "acme.com",
  "log": "acme.com verified, 2 leads written"
}
```

| field | meaning |
|---|---|
| `job_key` | stable id, 1-80 chars of letters, digits `. _ : -`. Reuse the same key for the same job, on every instance. |
| `title` | label shown on the card (max 120). Set on the first report, optional after. |
| `team` | `jf`, `cst` or `other` (drives the JF/CST filter). |
| `kind` | `queue` (a live fishing queue card), `current` (currently being worked), `backlog` (left over in a queue), `cold` (cold leads, used when Claude credits are out), `other`. |
| `queue` | which fishing queue the job belongs to: `jf-cst-directory`, `cst-rtb-leads`, `jf-rtb-hits` or `cst-tofu-bofu`. A `kind: queue` job with a `queue` fills that queue's card. A `kind: backlog` job with a `queue` is tagged "Left in <queue>" and counts toward that card's "Backlog left" strip (total minus processed). `null` clears it. |
| *(counts)* | **Everything is counted company-wise, never contact-wise.** `total`, `done`, `skipped`, `failed` are numbers of companies; a company counts once when it is finished, however many contacts it produced. Put contact results in `log` or `note` (e.g. "2 leads written"). The old `unit` field is accepted but ignored. |
| `total` | size of the job. Omit or `null` for open-ended jobs (shows a striped bar and a running count). Can be raised as new items land. |
| `done` / `add_done` | succeeded so far (absolute) / succeeded since the last report (increment). Use `add_*` when several instances report the same job. |
| `skipped` / `add_skipped` | passed over on purpose (shown in gold). |
| `failed` / `add_failed` | tried and failed (shown in red). |
| `current` | what it is working on right now. `null` clears it. |
| `note` | one line for a human (blocker, resume point). `null` clears it. |
| `status` | `running` (default), `paused`, `blocked`, `error`, `done`. Omit it to leave it as is. Reaching `total` closes the job as `done` automatically. |
| `log`, `log_level` | one activity line (max 500) with `info` / `warn` / `error`. Shows in Recent activity. |
| `stale_after_min` | how long without a report before the card says "No update" (default 30). Raise it for slow jobs. |
| `reset` | `true` starts a fresh run: zeroes the counts, resets the start time, brings an archived job back. |

Progress % = (done + skipped + failed) / total. Rate and ETA are computed from `started_at`.

A job shows **Needs a look** (and the tab gets a red count) when it is `paused`, `blocked`, `error`, or running but quiet longer than `stale_after_min`. A bot that hits a checkpoint or a stop condition should report `status: "paused"` or `"blocked"` with a `note` before it stops.

Response: `{ "ok": true, "jobs": [ <the updated row(s)> ] }`. Bad input is `400 {ok:false, error:"invalid", invalid:[...]}` and nothing is applied. Wrong or missing key is `401`.

### Other bot routes

- `GET /bot/jobs`: every job row (including archived), to read state back after a restart (resume from `done`).
- `POST /bot/delete-test`: deletes jobs whose `job_key` starts with `TEST-`. Use `TEST-` keys for smoke tests.

## Routes for people (Bearer jf_token)

- `GET /list`: `{ ok, me, canArchive, now, jobs, events }`. `jobs` = not archived, and finished jobs only for 7 days. `events` = latest 60 activity lines. `now` is the server clock so the page's "updated Xm ago" is right even if the browser clock is off.
- `POST /archive` `{ "job_key": "..." }`: hides a job from the tab (the x on a card). A later `running`/`paused`/`blocked`/`error` report or `reset` brings it back.

## Paste this into each Grok Bot prompt (`tvl_bot_prompts` rows, or the Cursor bootstrap)

```
PROGRESS REPORTING (required, one short call, never blocks the job if it fails):
POST https://ottvswkgqohurzilfafu.supabase.co/functions/v1/grokbot-progress/bot/report
Header X-JF-Bot-Key: <key from the bot secrets>   Header Content-Type: application/json
- When a job starts: send job_key, title, team (jf|cst), kind (queue|current|backlog|cold), queue (the fishing queue key, for queue and backlog jobs), total = number of companies (if known), reset:true.
- Count COMPANIES, not contacts. After each company: send job_key, add_done:1 (or add_skipped / add_failed), current:"<domain or name>", log:"<one line result>".
- If you pause, get blocked, or hit an error: send status ("paused"|"blocked"|"error") and a note saying why and where to resume.
- When finished: send status:"done".
For each live queue send kind:"queue" and queue:<key>, with job_key = that same key: jf-cst-directory (HubSpot list 20546), cst-rtb-leads (20301), jf-rtb-hits (20129), cst-tofu-bofu (20384).
- A backlog left over in one of those queues: kind:"backlog" plus the same queue key. Companies being worked right now: kind:"current". Cold leads (when Claude credits are out): kind:"cold".
- For a one-off run use a short stable job_key like <team>-<what>-<yyyymmdd>.
```

## Data

- `public.grokbot_jobs` (one row per `job_key`), `public.grokbot_events` (activity lines, pruned after 14 days), `public.grokbot_bot_keys`. RLS on, no policies, no grants to anon/authenticated: only the service role inside the function reaches them.
- Updates go through the SQL function `public.grokbot_report(jsonb, text)` so several bot instances adding to the same job never lose increments.

## Deploy

1. Migrations `20261205_grokbot_progress.sql` and `20261205b_grokbot_queue_cold.sql` (applied 2026-12-04; the second adds `queue` and `kind = cold`).
2. Edge function `grokbot-progress` (deployed 2026-12-04, v3: adds the HubSpot list sizes).
3. Publish `revops.html`, `revops-grokbot.js`, `revops-grokbot.css` (merge to `main` so GitHub Pages updates).
