# Night Shift Crew: stress test (2026-12-20)

> Note: every reviewer here, the "judge" included, is a Claude subagent role-playing that view. Scores are our own estimates, not the organizers'.

Two independent reviewers: a hackathon judge (rules and rubric) and an adversarial engineer (ran the code in /tmp copies and tried to break it). Nothing in either repo was changed.
Tags: [R] = reproduced, [I] = inferred from code. Lines are `src/crew/stages.ts` unless noted.

**Judge score:** about 29/100 today, about 67/100 if Phases 3-7 land as written.
**Test suite:** 36/36 pass (48 s), tsc clean, npm audit 0 vulns, line coverage 91%. `main.ts` is only 37.5% covered. None of the crash cases below have tests.

## Critical: could disqualify or kill the night run

1. **The planned mid-run kill breaks "6h unattended".** PHASES.md Phase 6 step 4 kills the run with `kill -9` partway through. Hard rule 5 says touching the run counts, so do the pull-the-plug test on a separate or backup run, or only after 6 clean hours.
2. **The run will stop after about 2 hours.** `nightshift.yml:5` sets `maxFiles: 3` and the loop exits there (line 255). Set maxFiles to about 40 and let `hours` end the run.
3. **Any error ends the night silently.** [R] There is no top-level catch and no supervisor (lines 234, 240, 313). One Gemini 429 gives up on the item, and three failures with maxFiles 3 end the run in minutes, with no timeline line and no report. Fix: a restart loop, a "crashed" timeline line, and retry with backoff.
4. **Two running copies wreck each other.** [R] There is no lock, and `recoverStaleAfterMs: 1` (line 167) lets a second copy take over a live stage and run `git checkout -- .`. Fix: a pid lock file.
5. **A missing cost turns the budget off.** [R] `budget.ts:45` sums `usd` with no check, so one missing value makes the total NaN and every comparison false. The ChatGPT Go Tirion calls may report no cost. Fix: reject non-finite values and treat NaN as over budget.
6. **A staged mutation survives the restart cleanup.** [R] `git checkout -- .` (line 161) restores from the index, so a mutation that was `git add`ed stays. Untracked test files and the item branch stay too. Nothing resets chrono between items (findings agreed by both reviewers). Fix: `reset --hard` to the base sha, a scoped `clean`, check out master, and assert a clean tree before each item.
7. **An over-budget restart after more than 60 s re-runs a stage and crashes.** [R] It spent past the cap and died with "Stage report did not succeed". Fix: cancel unfinished non-report runs before starting workers.
8. **A judge can't verify the run log.** The runs/ folder is committed once the next morning, and the sha, PR and Sonar columns are always `-` (line 158). Fix: push the timeline every 30 minutes and fill those columns.

## High

9. **It is hard to show that Tirion is the main AI tool.** Trailers are free text, every commit also has `Claude-Session`, and PHASES.md prompts spell out the code. Fix: commit Tirion session exports with a README table, and show Tirion on video.
10. **The agents make no real decisions.** Each one "calls its one tool exactly once" (line 165) in a fixed loop. `defineCrew` and task `context` are not in src/ yet. Fix: give Scout, Tester and Gatekeeper real choices and log their reasons.
11. **Handoffs go through the LLM's text.** [I] Outputs are read from `output.content` (lines 95, 210), and the model re-types handoff JSON (line 74). A fenced or paraphrased reply, or a skipped or doubled tool call, breaks things or doubles a PR. Fix: pass handoffs in code, read `toolResults`, and require exactly one tool call.
12. **Item ids repeat across runs.** [I] `item-${n}` (line 177) collides with the dry run's `Night-Shift-Item` trailers, so the idempotency check skips real work. Fix: id = night start + file path.
13. **A leftover state or config gives an empty night.** [I] A start time left over from the dry run ends the loop at once (lines 176, 198). `model: scripted` in `nightshift.yml:7` gives 20 s placeholder stages. Fix: refuse to start in either case unless `--test` is passed.
14. **The suggested Gemini model counts as $0.** [R] `google:gemini-3.5-flash` (PHASES.md:71) has no Omega price. Fix: pass a priceTable or use a priced id.
15. **`gh pr create` may target upstream wanasit/chrono.** [I] Fix: always pass `--repo lakshyaa-cmd/chrono --base master`.
16. **There is no night-level morning report.** The report is per item, and a time cap mid-item skips it (line 277). This costs the Best Morning Report bonus. Fix: write an aggregate report on every exit path.
17. **The README misstates cookbook 39 and 41.** 39 uses `defineWorkflow`, and 41 is cron plus `due-run`. The crew uses neither. Fix: describe it accurately or adopt them.
18. **Judges can't rerun the kill test after Phase 3.** It needs all the keys, and `kill -9` on npm can leave the tsx child alive. Fix: an offline `crew:demo` mode and `pkill -9 -f "tsx src/main.ts"` *(superseded: that misses the lock-holding node child; use `pkill -9 -f "src/main.ts"`, fixed in 7ede613)*.
19. **The `ciWait` stage is missing** from STAGES (`stage-names.ts:1`). Add it before real state exists.

## Medium

- A torn spend.jsonl line plus the next append breaks every restart. [R] (`budget.ts:20-27`)
- `index.lock` is deleted blindly at startup only (line 156).
- The branch and HEAD are never checked against `baseBranch`.
- Secrets: children get the full env, and error text goes verbatim into the public `timeline.log` (lines 190, 230). Scrub the env and redact tokens.
- Paths depend on the cwd (`main.ts:15-16`, `config.ts:59`).
- The run store is encrypted with `~/.omega/store.key`, so a different HOME (launchd) fails. Set `OMEGA_HOME`.
- Sonar: the gate status can be from a stale analysis (check against the head sha), and issues are paged 100 at a time.
- Timing: the chrono suite takes 276 s, so "3× pass" plus the Fixer's before and after runs can exceed Tirion's 900 s. `caffeinate` doesn't stop sleep on a closed lid on battery.
- Losing the Tirion session id on a kill mid-call stops `--resume` from working. Save it when the call starts.
- New-code coverage of 80% may fail PR gates on locale files, and chrono's New Code setting still isn't set to the reference branch.
- The story is weak (Italian locale parsers, one fix rule). Lead with the Bug Time Machine.

## Low
- timeline.log and timeline.jsonl are written separately, so they can disagree after a kill.
- Timeline times are UTC, but the folder name is the IST date.
- Tirion spend mid-stage is not seen until the stage ends, and there is no per-call cap yet.
- `.env` is only read from `../.env`.
- Sonar way is still unconfirmed on Discord.

## Suggested order before the Dec 21 night
1. Run length and survival: maxFiles, a restart loop, backoff, a pid lock, the NaN budget fix, the git reset between items, and moving the kill out of the 6 h run (1-7).
2. A provable log: push the timeline periodically, fill sha/PR/analysis, and commit Tirion transcripts (8, 9).
3. Handoffs from code with unique item ids, and ciWait added to STAGES (11, 12, 19).
4. Real agent decisions plus the aggregate morning report (10, 16).
5. A demo mode, the README kill command, and accurate cookbook claims (17, 18).
