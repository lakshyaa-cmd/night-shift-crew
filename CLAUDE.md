# Night Shift Crew: context for every session

Read this file first, then `PHASES.md`, then the latest entry in `HANDOFF.md`.
Work only on the phase the user names. When you finish, append to `HANDOFF.md`.

## What we are building
Entry for the WeMakeDevs **Night Shift** hackathon (https://www.wemakedevs.org/hackathons/nightshift).
**Submissions close Wed 2026-12-23, 11:59 PM IST.** Solo entrant: lakshya (GitHub `lakshyaa-cmd`).

**Night Shift Crew**: a team of Omega agents that works overnight on a real open-source repo
(our fork of `wanasit/chrono`). For each weak file it writes tests, *proves* they catch bugs,
fixes safe SonarQube issues, and opens one small PR that SonarQube has approved.
By morning it leaves an honest "shift handover" report.

Pitch: *"Overnight, it writes tests that provably catch bugs (planted ones and your repo's real
past ones), fixes what Sonar flags, and tells you honestly what went wrong."*

## Repos and folders
| What | Where |
|---|---|
| Crew code (this repo) | `github.com/lakshyaa-cmd/night-shift-crew` (public, branch `main`) |
| Target repo | `github.com/lakshyaa-cmd/chrono` (public fork, branch `master`) |
| Local root on the Mac | `~/Desktop/Hackathons/night shift/` |
| Local clones | `night shift/night-shift-crew/` and `night shift/chrono/` |
| Secrets | `night shift/.env` (never commit; `.env` is in `.gitignore`) |

`.env` keys: `GEMINI_API_KEY` (Omega agents only; Tirion uses the ChatGPT sign-in), `SONAR_TOKEN`, `SONAR_ORG`, plus `TIRION_VORTEX_*` (see below).

## HARD RULES (breaking one = disqualified or big point loss)
1. **Tirion writes the crew's code.** Tirion (Sonar's coding agent) must be the *main* AI tool.
   Claude sessions write specs, Tirion prompts, config (CI YAML, sonar properties), docs and reviews,
   and do **not** hand-write crew source code. Run the prompts in `PHASES.md` through Tirion
   (interactive, or `tirion --prompt`). Every other AI tool used (Claude) is listed in README.
2. **Omega runs the agents** (`@future-agi/omega-core`, TypeScript, Node 22.18+).
3. **SonarQube Cloud** on the repo with **the event's quality gate passing on `main`**, on real code with real coverage. The rules don't name the gate, so use SonarQube Cloud's built-in default **"Sonar way"**, untouched: never create a custom gate, never change or weaken it, never change its conditions to get green. (Ask in the WeMakeDevs Discord to confirm; if organizers name a different gate, use that.)
4. Repo public, with an **open-source LICENSE (MIT, added 2026-12-19)**, a **README** and **no committed secrets**. Code, agents and SonarQube projects must be created during the hackathon (Dec 17-23); repo started 2026-12-19.
5. `runs/` holds a timestamped log of **≥6 consecutive hours unattended**. Answering an agent counts as touching it, and so does a manual kill: record the pull-the-plug test on the dry run or the backup run, never inside the real night's run.
6. **Pull-the-plug test**: kill mid-job, restart, it resumes from the last saved step and redoes no finished work. Judges rerun this.
7. Demo video **≤3 min**: Tirion building it, agents working, pull-the-plug test. Plus feedback form.
8. No employer code or secrets. Keys only in `.env`.
9. Never mark Sonar issues "Accepted"/"Won't fix" to pass a gate. Never weaken or skip tests.
10. Fixer never edits test files; Tester never edits source files.
11. **Nothing faked or staged** (disqualification): never hand-edit, trim or regenerate anything in `runs/`; the pull-the-plug in the video is a real kill of a real run; the project is new, not recycled.
12. Solo team: lakshya is on one team only. Register the team and star Omega before close.

## Rubric (100) and how we earn it
- **25 Tirion + SonarQube**: Tirion visibly built it (session IDs in commit trailers `Tirion-Session: <id>`, `/review` on PRs; Vortex is a paid add-on our Free org can't get, so edits are checked with eslint-plugin-sonarjs + `/review`); issues fixed visibly on PRs (Sonar PR decoration); gate green on real code.
- **25 Omega**: real agents with roles handing typed work to each other (`defineCrew` + task `context`); each agent stage is its own durable step; 8-10h unattended run; readable timeline log; resume receipt.
- **20 Tools together**: Sonar picks the work, eslint-plugin-sonarjs + Tirion `/review` check every Tirion edit (new issues block the handoff), PR quality gate + delta ledger accepts. Log a "verification chain" per PR.
- **20 Would a team leave it running**: tests proven by sabotage, behaviour-safe fixes only, small PRs with reviewer-minutes, suspected bugs flagged not locked in, budget cap.
- **10 Video**.
- Bonuses: **Best Morning Report** (AirPods; short + honest, "what went wrong" first). **Best social post** (Keychron). Star Omega repo for HomeView draw.

## Architecture (decided)
One target file = one **work item**. Each agent stage is its **own durable step** (FileDurableRunStore is the source of truth; git is only used to clean a half-finished edit).

1. **Scout**: SonarQube Cloud API → next file by (low coverage, many open issues); skips files on the skip list (FileMemoryStore).
2. **Tester**: `tirion --prompt` writes tests for that file only. Keep a test only if it passes 3× in a row. Before handoff: eslint-plugin-sonarjs + Tirion `/review`; block on new issues.
3. **Saboteur**: plants 3-5 small mutations (flip operator, off-by-one, swap branch, change constant) in the source file, one at a time; tests that catch none are dropped. Records "caught X of Y". Restores the file after each.
4. **Fixer**: `tirion --prompt` with the file's exact Sonar issue keys, **allowlisted behaviour-safe rules only** (e.g. unused vars/imports, `prefer-const`, redundant code, duplicate literals; decide final list in Phase 4). Full test suite before and after; may not touch tests.
5. **Gatekeeper** (LLM agent): Tirion `/review` on the diff → push branch → open **one PR per file** on the fork → **ciWait** is its own durable stage (added to STAGES in Phase 2b prompt 5) (PR number + head sha saved before polling; resume polls the same PR, never opens a second; no CI result after 25 min = PR marked "unsure") reading `api/qualitygates/project_status?pullRequest=` (never rescan) → accept only if gate passes AND delta ledger improved (file coverage up, targeted issue keys closed via `api/issues/search?pullRequest=`). May send back to Fixer **once**. On fail: close PR, roll back, log reason.
6. **Bug Time Machine**: mine chrono's git history for bug-fix commits touching the file; run the new tests against each fix's **parent** commit; report "would have caught N real bugs" with links.
7. **Reporter**: "shift handover" → `runs/<date>/morning-report.md` + one-page HTML + GitHub issue + ~60s voice note (macOS `say -o handover.aiff`) + optional Discord webhook. After a budget stop the report runs on a local no-cost model, and the report and timeline say so. Order: **What went wrong → Needs your attention (suspected bugs, unsure PRs) → What it did** (merge-first list, reviewer minutes, Sonar before/after, sabotage score, real bugs caught).

Cross-cutting: `nightshift.yml` (target repo, hours, max files, budget, rule allowlist, model); budget guard (hard $/call cap, graceful stop + report); timeline log `runs/<date>/timeline.log` one line per step: `time | agent | step | file | tirion_session | sha | sonar_analysis | duration | note`; handoff note from each agent to the next; **resume receipt** printed on restart (step, status skipped/resumed/re-run, checkpoint, time saved), `--dry-run` shows it without running.

Durability details: commit trailer `Night-Shift-Item: <id>` makes commits/PRs idempotent (check before creating); on resume `prepareItem` resets the item branch to the last finished stage's sha and removes a stale `.git/index.lock` only when no git is running (Phase 2b prompt 4; before it: whole-tree `git checkout -- .`); Tirion exit 75 → retry, 143 → timeout, skip; save Tirion `session_id` in the step so `--resume` can continue.

## Tools: verified facts
**Tirion** (docs https://www.tirioncode.com/docs/): install `curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`.
Headless: `tirion --prompt "…" --format result-json --prompt-permission-mode fail-on-ask --timeout 900 --cd <dir>`; `-p` repeatable; `--prompt @file`; `--access`; `--mode ask` (read-only); `--allow-network`; `--resume <session_id>`.
JSON: `final_text`, `outcome`, `session_id`, `usage`. Exit: 0 ok, 1 failed/refused, 2 bad flag, 3 unknown id, 75 provider lost (retry), 130/143 cancelled/timeout.
Provider key: named in `$TIRION_HOME/config/user-settings.toml` (or `TIRION_SETTINGS_PATH`). Login options include ChatGPT sign-in, API key, Ollama.
**Vortex** (SonarQube inside Tirion): Guide → Verify → Solve. Headless env: `TIRION_VORTEX_TOKEN`, `TIRION_VORTEX_CLOUD` (eu|us), `TIRION_VORTEX_ORGANIZATION`, `TIRION_VORTEX_PROJECT`. **Paid add-on (Team/Enterprise + separate subscription): not available on our Free org.** Preflight `tirion vortex status` is only logged, never fails the run; Vortex is used automatically if it ever passes. Free replacement: eslint-plugin-sonarjs (run from the crew repo, never added to chrono) + Tirion `/review` locally, SonarQube Cloud CI scan on each PR. No local SonarQube Docker. Pre-existing issues are *context*, so pass issue keys explicitly in Fixer prompts.
**Omega** (https://github.com/future-agi/omega, docs `docs/public-docs/`, cookbook `examples/cookbook/`): `npm install @future-agi/omega-core`; agents = `{name, instructions, model: "vendor:model"}`; `runAgent`; `defineCrew` (tasks with agent, description, expectedOutput, `context`); `DurableRunController` + `DurableRunWorker` + `FileDurableRunStore`; `FileMemoryStore`; OTel tracing. Model string for Gemini: check docs (e.g. `google:<model>`). **Verify API names against the docs before prompting Tirion.**
**Models, update 2026-12-23:** the ChatGPT quota ran out (resets 2027-01-18), so Tirion runs on the user's **Claude Pro plan** (`claude_code` / `claude-sonnet-5-6`), approved for Dec 23 only; ask the user before using it on any later day. The Gemini key is still only for the Omega agents. Original plan: **Models** (decided 2026-12-19): **Tirion runs on the user's ChatGPT Go subscription** (signed in with ChatGPT, model **GPT-6 Luna**, Tirion v0.5.0). The **Gemini API key is only for the Omega agents**; keep their calls light, add backoff + retry. Subscription usage caps may throttle Tirion during the long run: treat rate-limit failures as retry-later (backoff), log them under "what went wrong", and size maxFiles from the Phase 6 dry run.

## SonarQube setup rules (from judge review)
- Use **CI-based analysis** (GitHub Actions) with `sonar.javascript.lcov.reportPaths=coverage/lcov.info`; turn **Automatic Analysis off** (it imports no coverage).
- Set `sonar.sources` / `sonar.tests` / `sonar.test.inclusions` so tests are not counted as source.
- chrono: New Code = **reference branch** `master` at the fork point so legacy issues don't fail the gate; PR decoration on. (SonarQube Cloud ignores the reference-branch setting for our org, so New Code stays "previous version"; PR analysis is unaffected.)
- Crew repo: its own tests + lcov so its gate passes on real code.

## Target: chrono facts
TypeScript, Jest, ~18k lines in `src/`, MIT, ~327 bug-fix commits (149 since 2022), 162 test files. Coverage (Phase 1): lines 93.1%, branches 83.2%; 44 files under 90% lines, mostly `src/locales/`. Fallbacks if coverage is too high: `jkbrzt/rrule`, `krisk/Fuse`.

## Schedule (IST)
Dec 19-21 build (Phases 0-5, with 2b hardening before 3) · Dec 21 afternoon dry run (Phase 6) · **Dec 21 night: 8-10h run** (go/no-go at Dec 21 18:00 IST, plan B in PHASES Phase 6) · Dec 22: video, 1-2 upstream PRs, social post, backup run (Phase 7) · Dec 23: submit with buffer (Phase 8).

## Style: PONYTAIL (every session, every Tirion prompt)
Write the smallest code that fully implements each feature. The features in this file are **decided: do not cut or shrink them** (the user reviewed a cut-down version and chose to keep the full plan). Reuse what exists (Omega, Tirion, git, Jest, Sonar API) before writing code; no new dependency for a few lines; no extra options or "for later" code beyond what is listed here. Never cut: the hard rules above, error handling that prevents data loss, secrets hygiene. Short, plain replies.

### Ponytail commands per phase (needs the full ponytail plugin installed in Claude Code on the Mac)
- **Every session:** start with `/ponytail full` (not ultra: ultra questions the request and would fight the decided feature list). It governs code size only and **never cuts decided features**.
- **Phases 0-1:** `/ponytail-review` on the CI config before pushing.
- **Phases 2-5:** `/ponytail-review` on each Tirion change before committing; `/ponytail-debt` at the end of each phase.
- **End of Phase 5:** `/ponytail-audit` on the whole crew repo before the real run.
- **Phase 6:** `/ponytail-review` on any fixes after the dry run.
- **Phase 7:** `/ponytail-review` on the 1-2 upstream PRs to chrono; `/ponytail-gain` numbers can go in the writeup.
- **Never** use `/ponytail-task-to-pr`: it has Claude write the code, which breaks hard rule 1 (Tirion writes the code).
