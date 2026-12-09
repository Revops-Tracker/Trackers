/* Reason lines for the Grok Bot "Needs a look" tile. Run: node --test revops-grokbot.test.js */
const test = require("node:test");
const assert = require("node:assert/strict");
const gb = require("./revops-grokbot.js");

const T = Date.parse("2026-12-08T14:18:00.000Z");
const BLOCKED = {
  job_key: "tvl-20129-20261207",
  title: "JF RTB hits",
  team: "jf",
  kind: "queue",
  queue: "jf-rtb-hits",
  status: "blocked",
  note: "Smart Offices & Smart Homes: awaiting Max GO (panel 137); Fabre Tech: awaiting Max GO (panel 137); T-Tech Solutions LLC: awaiting Max GO (panel 137); Mytech Partners: awaiting Max GO (panel 137); RCG Inc.: awaiting Max ruling on federal signals (panel 137)",
  stale_after_min: 90,
  reported_by: "bot:tvl-verifier",
  updated_at: "2026-12-07T19:11:48.891Z",
};

test("a blocked job that has gone quiet says why, including a previous-day key", () => {
  assert.equal(gb.isQuietAt(BLOCKED, T), true);
  assert.equal(gb.needsAttnAt(BLOCKED, T), true);
  assert.equal(gb.queueLabel(BLOCKED), "JF RTB hits");
  assert.equal(gb.reporterLine(BLOCKED.reported_by), "Reported by the TVL verifier");
  assert.equal(
    gb.whyText(BLOCKED, T),
    "Blocked: " + BLOCKED.note + ". Quiet: no update for 19 hr, expected every 90 min. From Dec 7 (a previous day) and probably dead."
  );
  assert.match(gb.updatedLine(BLOCKED, T), /^Updated 19 hr ago · Dec 7, .+PM/);
});

test("quiet is not only for running jobs, and a fresh blocked job is not called quiet", () => {
  const fresh = { ...BLOCKED, updated_at: "2026-12-08T14:00:00.000Z", job_key: "tvl-20129-20261208" };
  assert.equal(gb.isQuietAt(fresh, T), false);
  assert.equal(gb.whyText(fresh, T), "Blocked: " + BLOCKED.note + ".");
  const runningQuiet = { status: "running", stale_after_min: 90, updated_at: "2026-12-08T12:00:00.000Z", job_key: "tvl-20301-20261208", note: "still going" };
  assert.equal(gb.isQuietAt(runningQuiet, T), true);
  assert.equal(gb.whyText(runningQuiet, T), "Quiet: no update for 2 hr 18 min, expected every 90 min.");
  const runningFresh = { ...runningQuiet, updated_at: "2026-12-08T14:00:00.000Z" };
  assert.equal(gb.needsAttnAt(runningFresh, T), false);
  assert.equal(gb.whyText(runningFresh, T), "");
});

test("an error with no note, and a paused job from yesterday that is still reporting", () => {
  const err = { status: "error", note: "", stale_after_min: 30, updated_at: "2026-12-08T11:00:00.000Z", job_key: "other" };
  assert.equal(gb.whyText(err, T), "Error, and no reason was given. Quiet: no update for 3 hr 18 min, expected every 30 min.");
  const paused = { status: "paused", note: "Stopped at acme.com.", stale_after_min: 90, updated_at: "2026-12-08T14:10:00.000Z", job_key: "maxtvl-20129-20261207" };
  assert.equal(gb.isQuietAt(paused, T), false);
  assert.equal(gb.whyText(paused, T), "Paused: Stopped at acme.com. From Dec 7 (a previous day) and probably dead.");
});

test("a finished job is not flagged, even with an old key", () => {
  const done = { status: "done", updated_at: "2026-12-07T19:11:48.891Z", job_key: "tvl-20129-20261207", stale_after_min: 90 };
  assert.equal(gb.isQuietAt(done, T), false);
  assert.equal(gb.needsAttnAt(done, T), false);
  assert.equal(gb.whyText(done, T), "");
});

test("the day on the job key is US Eastern, and only a real date counts", () => {
  assert.equal(gb.etDayKey(Date.parse("2026-12-08T04:30:00.000Z")), "20261207");
  assert.equal(gb.etDayKey(Date.parse("2026-12-08T05:30:00.000Z")), "20261208");
  assert.equal(gb.keyRunDate("tvl-20129-20261207"), "20261207");
  assert.equal(gb.keyRunDate("maxtvl-20384-20261208"), "20261208");
  assert.equal(gb.keyRunDate("live-20546-20261208"), "20261208");
  assert.equal(gb.keyRunDate("backlog-jf-rtb-hits"), null);
  assert.equal(gb.keyRunDate("tvl-20129-20260231"), null);
  const sameDay = { status: "blocked", note: "x", stale_after_min: 90, updated_at: "2026-12-08T14:00:00.000Z", job_key: "tvl-20129-20261208" };
  assert.equal(gb.whyText(sameDay, T), "Blocked: x.");
});

test("reporters are named in plain words, with a readable fallback", () => {
  assert.equal(gb.reporterName("bot:grok-bot"), "Grok Bot");
  assert.equal(gb.reporterName("bot:tvl-verifier"), "the TVL verifier");
  assert.equal(gb.reporterName("bot:max-tvl-feed"), "the Max TVL feed");
  assert.equal(gb.reporterName("live:tvl-coord"), "live TVL coordination");
  assert.equal(gb.reporterName("bot:new-helper"), "New Helper");
  assert.equal(gb.reporterName(""), "");
  assert.equal(gb.reporterLine(null), "");
});

test("a zero count is not a warning, and no jobs is not a button", () => {
  assert.deepEqual(gb.lookTileState(false, 0, false), { value: "–", caption: "nothing reported yet", warn: false, button: false, open: false });
  const zero = gb.lookTileState(true, 0, false);
  assert.equal(zero.value, "0");
  assert.equal(zero.caption, "none right now");
  assert.equal(zero.warn, false);
  assert.equal(zero.button, true);
  const html = gb.lookTileHtml(true, 0, false);
  assert.equal(html.includes("warn"), false);
  assert.match(html, /none right now/);
  assert.doesNotMatch(html, /show which/);
  const open = gb.lookTileHtml(true, 1, true);
  assert.match(open, /warn/);
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /<button/);
  const shut = gb.lookTileHtml(true, 1, false);
  assert.match(shut, /show which/);
  assert.match(shut, /aria-expanded="false"/);
});

test("archived and done JF rows never count, and a real paused job still does", () => {
  const t = Date.parse("2026-12-09T14:57:00.000Z");
  const rows = [
    { job_key: "backlog-jf-cst-directory", title: "JF CST directory backlog", team: "jf", kind: "backlog", queue: "jf-cst-directory", status: "done", archived: false, updated_at: "2026-12-09T14:15:07.717Z", finished_at: "2026-12-04T21:02:37.989Z", stale_after_min: 4320, reported_by: "bot:max-tvl-feed" },
    { job_key: "backlog-jf-rtb-hits", title: "JF RTB backlog", team: "jf", kind: "backlog", queue: "jf-rtb-hits", status: "done", archived: false, updated_at: "2026-12-09T14:15:06.497Z", finished_at: "2026-12-09T14:15:06.497Z", stale_after_min: 4320, reported_by: "bot:max-tvl-feed" },
    { job_key: "tvl-20129-20261207", title: "JF RTB hits", team: "jf", kind: "queue", queue: "jf-rtb-hits", status: "blocked", archived: true, updated_at: "2026-12-07T19:11:48.891Z", stale_after_min: 90, reported_by: "bot:tvl-verifier", note: "awaiting Max GO" },
  ];
  for (const j of rows) {
    assert.equal(gb.needsAttnAt(j, t), false, j.job_key);
    assert.equal(gb.isQuietAt(j, t), false, j.job_key);
  }
  assert.equal(gb.onTab(rows[2]), false);
  assert.deepEqual(gb.tabCounts(rows, "jf", t), { running: 0, active: 0, attn: 0, finished: 2 });
  assert.equal(gb.lookTileState(true, 0, false).caption, "none right now");
  assert.equal(gb.lookTileState(true, 0, false).warn, false);
  const paused = { job_key: "live-20129-20261209", team: "jf", status: "paused", archived: false, updated_at: "2026-12-08T21:18:22.286Z", stale_after_min: 90, reported_by: "live:tvl-coord", queue: "jf-rtb-hits", note: "Idle" };
  assert.equal(gb.tabCounts([paused], "jf", t).attn, 1);
  assert.equal(gb.needsAttnAt(paused, t), true);
  assert.match(gb.lookTileHtml(true, 1, false), /<button/);
  assert.match(gb.whyText(paused, t), /^Paused: Idle\./);
});

test("quiet starts after stale_after_min, not at it", () => {
  const j = { status: "blocked", updated_at: new Date(T - 90 * 60000).toISOString(), stale_after_min: 90, job_key: "x" };
  assert.equal(gb.isQuietAt(j, T), false);
  j.updated_at = new Date(T - 90 * 60000 - 1).toISOString();
  assert.equal(gb.isQuietAt(j, T), true);
});
