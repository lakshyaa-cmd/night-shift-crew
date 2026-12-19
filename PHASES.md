# Build phases

One fresh session per phase. Start each session with:
> "Read CLAUDE.md, PHASES.md and the last HANDOFF.md entry. We're doing Phase N."

Each phase lists: **Goal · Who · Inputs · Steps / Tirion prompts · Done when · Handoff**.
Tirion prompts are run by the user in Tirion (with Vortex on), or headless:
`tirion --cd ~/Desktop/Hackathons/"night shift"/night-shift-crew --prompt "<prompt>"`.
After each Tirion prompt that changes code: run tests, commit with trailer `Tirion-Session: <id>`.
Claude may refine a prompt before it runs (check Omega docs for exact API names) but does not write the crew code itself.
**Ponytail ultra:** every prompt below ends with the line *"Smallest code that fully works; reuse Omega/Node/git built-ins; no new dependencies, options or abstractions."* Paste it if missing. If a step looks unjustified, cut it and note it in HANDOFF.md.

Status: ☐ = not started, ◐ = in progress, ☑ = done. Update the status line of the phase when you finish.

---

## Phase 0: Accounts and machine setup  ☐
**Goal:** everything needed to build is in place. **Who:** user, Claude guides. **Time:** 30 min.
Steps:
1. Tirion installed ✔ (2026-12-19), signed in with ChatGPT (Go plan), model GPT-6 Luna ✔. Run `tirion doctor`.
2. Gemini API key from https://aistudio.google.com/apikey (for the Omega agents only).
3. SonarQube Cloud: sign up with GitHub → organization for `lakshyaa-cmd`; My Account › Security → token.
4. `node -v` ≥ 22.18 (else `brew install node@22`).
5. Clone both repos into `~/Desktop/Hackathons/night shift/`:
   `git clone https://github.com/lakshyaa-cmd/night-shift-crew` and `git clone https://github.com/lakshyaa-cmd/chrono`.
6. Create `night shift/.env`:
   ```
   GEMINI_API_KEY=
   SONAR_TOKEN=
   SONAR_ORG=
   TIRION_VORTEX_TOKEN=        # same as SONAR_TOKEN
   TIRION_VORTEX_CLOUD=eu      # or us, match your SonarQube Cloud region
   TIRION_VORTEX_ORGANIZATION= # same as SONAR_ORG
   TIRION_VORTEX_PROJECT=      # set per repo in Phase 1
   ```
7. Star https://github.com/future-agi/omega (HomeView draw). Registration on WeMakeDevs ✔.

**Done when:** `tirion doctor` passes, `node -v` ≥ 22.18, `.env` filled, both repos cloned.
**Handoff:** note Tirion login method, Sonar region, any blockers.

---

## Phase 1: SonarQube + CI on both repos  ☐
**Goal:** both repos analysed by SonarQube Cloud in CI with coverage; gates green on default branch. **Who:** Claude writes config (allowed: config, not crew code), user clicks in SonarQube UI. **Time:** 2-3 h.
Steps:
1. SonarQube Cloud: import both repos; for each, **Administration › Analysis Method → turn Automatic Analysis OFF**.
2. Add GitHub secret `SONAR_TOKEN` to both repos.
3. **chrono**: add `sonar-project.properties` (`sonar.projectKey`, `sonar.organization`, `sonar.sources=src`, `sonar.tests=src,test`, `sonar.test.inclusions=**/*.test.ts,**/*.spec.ts,test/**`, `sonar.exclusions` for tests, `sonar.javascript.lcov.reportPaths=coverage/lcov.info`) and `.github/workflows/sonar.yml` (on push to master + pull_request: `npm ci`, `npx jest --coverage`, SonarQube scan action). Adjust paths to chrono's real layout.
4. chrono New Code definition: **Reference branch = master**. Confirm PR decoration is on (GitHub App).
5. Measure baseline: `npx jest --coverage` locally → record overall % and the 20 least-covered files in `HANDOFF.md`. If overall coverage > 85% and few weak files, stop and discuss switching to rrule.
6. **night-shift-crew**: same workflow + properties (src/ and test/ split, lcov). Gate will be checked again after Phase 2 adds code.
7. Set `TIRION_VORTEX_PROJECT` in `.env` to chrono's project key; `tirion vortex status` passes.

**Done when:** a push to chrono master shows coverage in SonarQube Cloud; a test PR on chrono gets a Sonar decoration comment; gate green on master; `tirion vortex status` ok.
**Handoff:** project keys, baseline coverage, least-covered files, open issue count, rule types most common.

---

## Phase 2: Crew skeleton + durability (via Tirion)  ☐
**Goal:** an Omega crew with 7 placeholder agents that runs as durable steps, logs a timeline, survives kill -9, and prints a resume receipt. **Who:** Tirion writes, Claude reviews. **Time:** 3-4 h.
Before prompting, the Claude session reads Omega docs (quickstart, durable runs, defineCrew, FileMemoryStore) and fixes exact API names in the prompts below.

Tirion prompts (run in order, test + commit after each):
1. *"Create a TypeScript Node 22 ESM project night-shift-crew: @future-agi/omega-core, vitest with v8 coverage (lcov). Run TS with `node --experimental-strip-types` (no tsx). Load ../.env with Node's `--env-file`. Folders src/, test/, runs/. .gitignore: .env, node_modules, coverage, runs/*/state. Scripts: test, coverage, crew. Add nightshift.json {targetRepoPath, targetRepoSlug, hours, maxFiles, ruleAllowlist} read with JSON.parse; fail fast with a clear message if a field is missing."*
2. *"Add src/timeline.ts: one function log(event) that appends a line `ISO time | agent | step | file | tirionSession | sha | sonarAnalysis | durationMs | note` to runs/<YYYY-MM-DD>/timeline.log. One small test."*
3. *"Using Omega's DurableRunController, DurableRunWorker and FileDurableRunStore (store in runs/state), model one work item (a target file) as separate durable steps: scout, test, sabotage, fix, gate, timeMachine, report. Each step is a placeholder agent that sleeps 20s and returns a typed result; each receives earlier steps' outputs as context and logs a one-line handoff note. Loop over work items until hours or maxFiles is reached. Finished steps must never run again after a restart. On every start print a resume receipt (item, step, done-skipped / re-run), remove a stale .git/index.lock in the target repo and `git checkout -- .` there before re-running an unfinished step."*
4. *"Add a test that simulates a crash mid-step and checks that finished steps are skipped on restart. Keep src/ coverage ≥80%."*

Manual check (pull-the-plug): `npm run crew`, wait for step 3 of item 1, `kill -9`, `npm run crew:dry` shows receipt, `npm run crew` continues without re-running done steps.
**Done when:** pull-the-plug check passes twice; tests green; crew repo Sonar gate green on main.
**Handoff:** exact Omega APIs used, file map, how to run, known gaps.

---

## Phase 3: Scout, Tester, Saboteur (via Tirion)  ☐
**Goal:** real work: pick a file, write tests that pass 3×, prove they catch planted bugs. **Time:** 5-6 h.
Tirion prompts:
1. *"Add src/sonar.ts: three functions over SonarQube Cloud Web API with global fetch and SONAR_TOKEN: fileCoverage(projectKey, opts) via api/measures/component_tree, issues(projectKey, file, pullRequest?) via api/issues/search, gateStatus(projectKey, pullRequest) via api/qualitygates/project_status. Retry on 429/5xx with backoff. Test with one recorded fixture each."*
2. *"Implement the Scout agent: rank chrono source files by (low coverage, many open issues), skip files in an Omega FileMemoryStore skip-list, skip locale files already >90% covered, return {file, coverage, issueKeys}."*
3. *"Add src/tirion.ts: one function runTirion(prompt, dir) that spawns `tirion --prompt <prompt> --format result-json --prompt-permission-mode fail-on-ask --timeout 900 --cd <dir>` (Vortex env vars come from .env), returns {text, sessionId, ok}. Exit 75 or a rate-limit message: wait with backoff and retry (max 3). Exit 143: return ok=false. Test with a fake tirion script."*
4. *"Implement the Tester agent: call Tirion to write a Jest test file for the chosen source file only (never edit source). Rules for the prompt: no mocking of the module under test, assert documented behaviour, one describe per exported function. Run that test file 3 times; drop failing/flaky cases (ask Tirion to remove them, then re-run). If a test exposes behaviour that contradicts docs/types/comments, do not lock it in: record it as a 'suspected bug' with evidence."*
5. *"Implement the Saboteur agent: apply 3 simple regex mutations to the source file one at a time (flip a comparison operator, +1 on a numeric literal, negate an if condition), run the new test file, record which were caught, restore with `git checkout -- <file>`. If no mutant is caught, drop the test file. Output {caught, of}."*
**Done when:** on 3 real chrono files the crew produces passing tests with sabotage scores, no source changes left behind, timeline readable.
**Handoff:** sample scores, Tirion avg time/cost per file, failure modes seen.

---

## Phase 4: Fixer + Gatekeeper + PRs (via Tirion)  ☐
**Goal:** safe Sonar fixes and one Sonar-approved PR per file. **Time:** 5-6 h.
First (Claude): from Phase 1 issue stats, pick 3-5 behaviour-safe rule keys for `ruleAllowlist` (e.g. unused imports/vars, prefer-const, redundant boolean, duplicate string literal). Confirm with user.
Tirion prompts:
1. *"Implement the Fixer agent: given the file and its open Sonar issue keys filtered by ruleAllowlist, call Tirion with the exact issue list and the rule descriptions. Fixer may not edit test files (reject the diff if it does). Run the full chrono test suite before and after; if anything fails, revert and record why."*
2. *"Implement the Gatekeeper agent (Omega LLM role): run `tirion --mode ask --prompt '/review'` on the diff and log its verdict; create branch night-shift/<file-slug>, commit with trailers Night-Shift-Item and Tirion-Session (skip if a commit with that Night-Shift-Item exists), push, open a PR on the fork via the GitHub REST API with global fetch (reuse an existing PR for that branch). Poll gateStatus for the PR with backoff, max 15 min. Accept only if the gate passes AND file coverage rose AND the targeted issue keys are closed; otherwise close the PR and log why. Log one delta-ledger line: coverage before→after, issues closed, gate, PR link, reviewer minutes (≈ changed lines / 20, min 1)."*
**Done when:** 2 real PRs on the fork with Sonar decoration green; one deliberately bad change gets rejected and logged.
**Handoff:** PR links, rejection example, timings per file (needed to size the night run).

---

## Phase 5: Bug Time Machine + Reporter (via Tirion)  ☐
**Goal:** proof against real past bugs, and the morning report. **Time:** 4-5 h.
Tirion prompts:
1. *"Implement the Time Machine agent: find commits in chrono's history touching the file whose message matches /fix|bug/i (needs `git fetch --depth=2000`), for up to 3 of them check out the parent commit in a temporary git worktree, copy in the new test file, run it; a failing test there that passes on HEAD = 'would have caught this bug'. Record commit links. Clean up worktrees."*
2. *"Implement the Reporter: write runs/<date>/morning-report.md, at most one screen, sections in order: What went wrong (crashes recovered, files given up, tests dropped, mutants missed, rate-limit waits, with reasons) · Needs your attention (suspected bugs, rejected PRs) · What it did (PRs sorted by reviewer minutes, coverage before→after, issues closed, sabotage totals, real past bugs caught). Post it as one GitHub issue 'Night shift handover <date>' on the fork (update if it exists). Then turn the first two sections into ~150 spoken words and run `say -o runs/<date>/handover.aiff`."*
**Done when:** a 3-file run produces the report, the issue and the voice note; Time Machine finds ≥1 real bug or reports honestly none.
**Handoff:** sample report path, Time Machine results.

---

## Phase 6: Dry run, hardening, the real night  ☐  (Dec 21)
**Goal:** a clean 8-10 h unattended run logged in runs/. **Time:** afternoon + night.
1. 1-hour dry run on Gemini free tier: watch rate limits, cost, per-file time. Fix only blockers (via Tirion).
2. Set `nightshift.json`: hours 9, maxFiles from measured throughput.
3. Mac: plugged in, `caffeinate -dimsu npm run crew` (prevents sleep). No touching it.
4. During the run, once: `kill -9` and restart (record screen) to prove resume inside the real log.
5. Morning: check report, commit runs/<date>/ to the crew repo (not the state store).
**Done when:** ≥6 consecutive hours logged with timestamps, report generated, PRs open.
**Handoff:** run stats, issues to fix, best PR candidates.

---

## Phase 7: Video, upstream PRs, social, backup run  ☐  (Dec 22)
1. Video ≤2:50, captions: problem (15s) → Tirion building with Vortex rows visible (30s) → crew handoffs time-lapse (40s) → live kill + resume receipt (30s) → morning report + voice note + Time Machine reveal (40s) → PR with Sonar gate green (15s).
2. Pick the 1-2 best PRs and submit them to upstream `wanasit/chrono` following its contributing rules. No flooding.
3. Draft X + LinkedIn posts (clip of kill/resume + voice note), tag @SonarSource @FutureAGI_ @WeMakeDevs. User posts them.
4. Optional backup night run if the first one had problems.
5. README: what it does, agent roles, how to run, the pull-the-plug test, other AI tools used (Claude for planning/specs/review).

## Phase 8: Submit  ☐  (Dec 23, before 11:59 PM IST, aim for noon)
Checklist: public repo + README · SonarQube Cloud link, gate green on main · runs/ log ≥6h · video link · feedback form (Tirion + Omega) · social post links · Omega starred. Submit on the WeMakeDevs project page.
