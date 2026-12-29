# Re-check of Phase 2b prompts 1-2 (074253e, 3583362), 2026-12-20

> Note: every reviewer here, the "judge" included, is a Claude subagent role-playing that view. Scores are our own estimates, not the organizers'.

Three reviewers looked at this: one tried to break the run lock and supervisor, one tried to break retry with backoff, and one re-scored the entry as a judge and checked prompt 3. They worked only in /tmp copies. Tests: 54/54 pass, the same on 3 runs, and tsc is clean.
Judge score: about **34/100 now** (it was 29), and about 70 if the plan lands.

## Critical
1. **The documented kill command doesn't kill the crew.** [R, confirmed on the Mac, fixed in 7ede613] `pkill -9 -f "tsx src/main.ts"` matches only the tsx parent. The node child that holds the lock keeps running, so the restart is refused ("another crew is running"). The judges' rerun of pull-the-plug would fail. Fix: `pkill -9 -f "src/main.ts"` (prompt 2c).
2. ~~macOS `ps` cuts the command line at 79 columns.~~ **Not reproduced on the Mac** (2026-12-20): with no terminal attached, ps returned the full 319 characters, so the two-copies test was a real pass. `-ww` stays in 2c as a cheap safeguard.

## High
3. **A failed attempt killed at the wrong moment counts as done.** [R] Omega saves the run as succeeded first, and stages.ts only marks it failed afterwards. Fix: a `stageSucceeded` helper (2d).
4. **Over budget, the report's worker picks up a leftover stage.** [R] That stage spends more money, and the report is then given up. Fix: `controller.dispatch(id)` (2d), plus cancelling the other runs and running the report on a no-cost model (3).
5. **A stage that crashes the process re-runs forever.** [R] This uses up all 20 supervisor restarts. Fix: a recoveries count (2d).
6. **Ctrl-C or SIGTERM to night.sh restarts or orphans the crew,** and caffeinate exits with it. [R] Fix: a trap with `kill 0`, plus exit codes (2c).
7. **The torn spend line got worse.** [R] A torn line in the middle of the file throws on every start, so the night ends after 20 restarts. Prompt 3 must land.
8. **The crash line writes the raw error to the public timeline.** Fix: redaction inside appendTimelineEvent (6).

## Medium
- The 20-restart limit covers the whole night and is never reset (2c).
- Closing Terminal kills the night, so use nohup (2c).
- The lock reclaim `rm` has no `force` (2c).
- The clock moving backward makes the wait too long, and a missing time gives no wait at all (2d).
- An item is dropped silently at the hours cap (2d).
- A system-wide outage burns through every item (2d).
- A retry runs on the previous attempt's dirty tree (4).
- Prompt 3 had two different texts, one in PHASES.md and one in the file. The file now has the merged version.

## Low
- Refusals are logged as "crashed" (2c).
- Unhandled rejections skip the crash line (2c).
- `exitCode` can hang the crew (2c).
- The supervisor drops its restart line when start-time is missing (2c).
- The receipt shows "retry pending" for an item that was given up (2d).
- The retry wording in the timeline is unclear (2d).
- Demo crashes write into the real log (8).
- `--handover-only` doesn't take the lock (8).

## Docs
- The README still says `caffeinate -dimsu npm run crew` (2c updates it).
- HANDOFF.md has no entry for prompts 1-2 yet.
- The 074253e row in tirion-sessions.md leaves out package.json.

## Coverage
New-code coverage is 82.3% against an 80% gate. The riskiest prompts are 4 (git) and 6(f) (push): put git and exec behind injectable functions and test them against temp repos. Every prompt now ends with "run npm run coverage and report any new lines left uncovered".
