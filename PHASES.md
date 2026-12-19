# Build phases

One fresh session per phase. Start each session with:
> "Read CLAUDE.md, PHASES.md and the last HANDOFF.md entry. We're doing Phase N."

Each phase lists: **Goal · Who · Inputs · Steps / Tirion prompts · Done when · Handoff**.
Tirion prompts are run by the user in Tirion, or headless:
`tirion --cd ~/Desktop/Hackathons/"night shift"/night-shift-crew --prompt "<prompt>"`.
After each Tirion prompt that changes code: run tests, commit with trailer `Tirion-Session: <id>`.
Claude may refine a prompt before it runs (check Omega docs for exact API names) but does not write the crew code itself.
**Ponytail:** add to every prompt: *"Smallest code that fully implements this; reuse Omega/Node/git built-ins; no extra dependencies or options beyond what's asked."* Do not drop any feature listed here.

Status: ☐ = not started, ◐ = in progress, ☑ = done. Update the status line of the phase when you finish.

---

## Phase 0: Accounts and machine setup  ☑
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
   DISCORD_WEBHOOK_URL=        # optional
   ```
7. Star https://github.com/future-agi/omega (HomeView draw). Registration on WeMakeDevs ✔.

8. LICENSE (MIT) and a README stub are already in the crew repo ✔. Check `git log` shows no `.env` ever committed.

**Done when:** `tirion doctor` passes, `node -v` ≥ 22.18, `.env` filled, both repos cloned.
**Handoff:** note Tirion login method, Sonar region, any blockers.

---

## Phase 1: SonarQube + CI on both repos  ☑ (Vortex dropped: paid add-on, not on the Free plan)
**Goal:** both repos analysed by SonarQube Cloud in CI with coverage; gates green on default branch. **Who:** Claude writes config (allowed: config, not crew code), user clicks in SonarQube UI. **Time:** 2-3 h.
Steps:
1. SonarQube Cloud: import both repos; for each, **Administration › Analysis Method → turn Automatic Analysis OFF**.
   Quality gate: leave both projects on the default **"Sonar way"** gate (Project Settings › Quality Gate). Do not create or edit a gate. Post in the WeMakeDevs Discord help channel: "Which quality gate is 'the event's SonarQube quality gate', Sonar way?" and record the answer in HANDOFF.md.
2. Add GitHub secret `SONAR_TOKEN` to both repos.
3. **chrono**: add `sonar-project.properties` (`sonar.projectKey`, `sonar.organization`, `sonar.sources=src`, `sonar.tests=src,test`, `sonar.test.inclusions=**/*.test.ts,**/*.spec.ts,test/**`, `sonar.exclusions` for tests, `sonar.javascript.lcov.reportPaths=coverage/lcov.info`) and `.github/workflows/sonar.yml` (on push to master + pull_request: `npm ci`, `npx jest --coverage`, SonarQube scan action). Adjust paths to chrono's real layout.
4. chrono New Code definition: **Reference branch = master**. Confirm PR decoration is on (GitHub App).
5. Measure baseline: `npx jest --coverage` locally → record overall % and the 20 least-covered files in `HANDOFF.md`. If overall coverage > 85% and few weak files, stop and discuss switching to rrule.
6. **night-shift-crew**: same workflow + properties (src/ and test/ split, lcov). Gate will be checked again after Phase 2 adds code.
7. ~~Set `TIRION_VORTEX_PROJECT`; `tirion vortex status` passes.~~ Dropped 2026-12-20: Vortex is a paid add-on (Team/Enterprise + separate subscription); our Free org can't get it. `TIRION_VORTEX_PROJECT` stays set so Vortex is used automatically if it ever passes.

**Done when:** a push to chrono master shows coverage in SonarQube Cloud; a test PR on chrono gets a Sonar decoration comment; gate green on master.
**Handoff:** project keys, baseline coverage, least-covered files, open issue count, rule types most common.

---

## Phase 2: Crew skeleton + durability (via Tirion)  ☐
**Goal:** an Omega crew with 7 placeholder agents that runs as durable steps, logs a timeline, survives kill -9, and prints a resume receipt. **Who:** Tirion writes, Claude reviews. **Time:** 4-5 h.
Omega APIs checked against omega-core 1.7.0 docs and type declarations (2026-12-20); names in prompts 1, 4 and 5 are exact. Design (user decision): **one durable run per stage** for resume, plus **one `defineCrew` inside the gate stage** (Phase 4) for the review → decide handoff.

Tirion prompts (run in order, test + commit after each):
1. *"Create a TypeScript Node 22.18+ project (ESM, strict) named night-shift-crew. Dependencies: @future-agi/omega-core@^1.7.0, yaml. Dev: typescript, tsx, vitest, @vitest/coverage-v8 (coverage of src/ with the lcov reporter to coverage/lcov.info, so the existing Sonar workflow picks it up). Load ../.env with Node's built-in process.loadEnvFile (no dotenv). Keep the existing src/, test/, .github/, sonar-project.properties. Add runs/.gitkeep; .gitignore must keep .env, .env.*, node_modules/, coverage/, runs/*/state/ and add runs/state/. npm scripts: test (vitest run), coverage (vitest run --coverage), crew (tsx src/main.ts), crew:dry (tsx src/main.ts --dry-run). Commit package-lock.json."*
2. *"Add src/config.ts that loads and validates nightshift.yml with fields: targetRepoPath, targetRepoSlug, baseBranch, hours, maxFiles, budgetUsd, model, ruleAllowlist (string[]), sabotageMutants (number). Create a sample nightshift.yml. Unit-test validation."*
3. *"Add src/log/timeline.ts: append-only writer for runs/<YYYY-MM-DD>/timeline.log, one line per event: ISO time | agent | step | file | tirionSession | sha | sonarAnalysis | durationMs | note. Also a JSONL twin for machines. Unit-test it."*
4. *"Using @future-agi/omega-core, model one work item (one target file) as 7 stages run in order: scout, test, sabotage, fix, gate, timeMachine, report. Each stage is its own durable run: `const controller = new DurableRunController({ runtime: app.runtime, store: new FileDurableRunStore('runs/state/runs.json') })`; submit each stage with `controller.submitIfAbsent(stageAgent, { input: JSON.stringify(handoff) }, r => r.metadata?.item === itemId && r.metadata?.stage === stage, { metadata: { item: itemId, stage } })` and run it with `new DurableRunWorker({ controller, workerId, maxRuns: 1, recoverStaleAfterMs: 60_000 }).run()`. A stage whose run is already `succeeded` in the store is never submitted or run again. Each stage agent is `agent({ id, name, instructions, model, tools: [stageTool] })`: a role with one tool that does the stage's work and returns a typed result object (one TS type per stage); the agent calls the tool once and answers with its JSON. The app is `createOmega({ providers, agents, journal: false })`: the durable run per stage is the save point, and an interrupted stage re-runs from its start (with a journal Omega refuses to re-run a tool call that was in flight at the kill; found by the real kill -9 test). The handoff into a stage is `{ item, file, previous: [{ stage, output }] }`, built from that item's succeeded runs in the store. Each stage writes a one-line handoff note to the timeline. For now every stage tool sleeps 20 s and returns a placeholder result, and the model is `functionModel` from `@future-agi/omega-core/testing` (turn 1: call the tool; turn 2: return its JSON), registered as the app's provider. When `model` in nightshift.yml is a real model (e.g. `google:gemini-3.5-flash`, key `GEMINI_API_KEY`), use `createProviderFromModel(model)` instead. Process work items in a loop until hours or maxFiles is reached."*
5. *"On startup, read the durable store (`store.list()`, grouped by `metadata.item`/`metadata.stage`) and print a 'resume receipt' table (work item, step, status: done-skipped / resumed / pending, checkpoint id, time saved). With --dry-run print it and exit. Also clean a stale .git/index.lock in the target repo and discard uncommitted changes only if the in-progress step was interrupted."*
6. *"Add a budget guard: every model or Tirion call reports cost; when cumulative cost exceeds budgetUsd, finish the current step, mark the run 'stopped: budget' and go to the report step."*
7. *"Add tests for resume logic (simulate a crash mid-step) and the budget guard. Coverage of src/ should be ≥80%."*

Manual check (pull-the-plug): `npm run crew`, wait for step 3 of item 1, `kill -9`, `npm run crew:dry` shows receipt, `npm run crew` continues without re-running done steps.
**Done when:** pull-the-plug check passes twice; tests green; crew repo Sonar gate green on main.
**Handoff:** exact Omega APIs used, file map, how to run, known gaps.

---

## Phase 3: Scout, Tester, Saboteur (via Tirion)  ☐
**Goal:** real work: pick a file, write tests that pass 3×, prove they catch planted bugs. **Time:** 5-6 h.
**Sonar checks (decided 2026-12-20, Free plan only):** Vortex is a paid add-on, so every Tirion edit is checked locally by `eslint-plugin-sonarjs` (installed and run from the night-shift-crew repo, **never** added to chrono's package.json) plus Tirion `/review`; new issues block the handoff. The real SonarQube Cloud scan runs in chrono's CI on each PR (Phase 4). No local SonarQube Docker.
Tirion prompts:
1. *"Add src/sonar/client.ts for SonarQube Cloud Web API (token from env): getFileMeasures(projectKey, branch|pullRequest) for coverage and uncovered_lines per file, searchIssues(projectKey, file, pullRequest?), getAnalysis/qualityGateStatus(analysisId or pullRequest). Retry with backoff on 429/5xx. Unit-test with recorded fixtures."*
2. *"Implement the Scout agent: rank chrono source files by (low coverage, many open issues), skip files in an Omega FileMemoryStore skip-list, skip locale files already >90% covered, return {file, coverage, issueKeys}."*
3. *"Add src/tirion.ts: a wrapper that runs `tirion --prompt … --format result-json --prompt-permission-mode fail-on-ask --timeout N --cd <dir>` passing TIRION_VORTEX_* env through, parses final_text/outcome/session_id/usage, retries once on exit 75, treats 143 as timeout, stores session_id in the durable step so --resume can continue. Also a `vortexPreflight()` run once at crew start: `tirion vortex status`, result written to the timeline only; it never exits or fails the run, and if it passes Tirion uses Vortex automatically. Unit-test with a fake tirion binary."*
3b. *"Add src/checks/: `sonarjsCheck(chronoDir, files)` runs ESLint through its Node API with eslint-plugin-sonarjs and typescript-eslint, both dev dependencies of night-shift-crew (never chrono's package.json), with a flat config built in code; returns issues {rule, file, line, message}. `newIssues(before, after)` compares two results by rule+file+message. `tirionReview(chronoDir)` runs Tirion `/review` read-only (`--mode ask`) on the working-tree diff and returns its verdict and findings. `checkEdit()` = sonarjs before/after + /review; it blocks the handoff when the edit adds sonarjs issues or /review raises a blocking finding. Unit-test with fixtures and a fake tirion binary."*
4. *"Implement the Tester agent: call Tirion to write a Jest test file for the chosen source file only (never edit source). Rules for the prompt: no mocking of the module under test, assert documented behaviour, one describe per exported function. Run that test file 3 times with `npx jest --findRelatedTests <source file>` in the chrono dir; drop failing/flaky cases (ask Tirion to remove them, then re-run). Before handoff run `checkEdit()` on the new test file; new sonarjs issues or a blocking /review finding go back to Tirion to fix, else the item is given up with the reason. If a test exposes behaviour that contradicts docs/types/comments, do not lock it in: record it as a 'suspected bug' with evidence."*
5. *"Implement the Saboteur agent: apply sabotageMutants simple mutations to the source file one at a time (flip comparison, +1/-1 on numeric literal, negate condition, swap && and ||, return early), run the new tests (`npx jest --findRelatedTests <file>`), record which mutants were caught, restore the file exactly (verify with git diff). Tests that catch nothing are removed. Output caughtX/ofY."*
**Done when:** on 3 real chrono files the crew produces passing tests with sabotage scores, no source changes left behind, timeline readable.
**Handoff:** sample scores, Tirion avg time/cost per file, failure modes seen.

---

## Phase 4: Fixer + Gatekeeper + PRs (via Tirion)  ☐
**Goal:** safe Sonar fixes and one Sonar-approved PR per file. **Time:** 5-6 h.
First (Claude): from Phase 1 issue stats, pick 3-5 behaviour-safe rule keys for `ruleAllowlist` (e.g. unused imports/vars, prefer-const, redundant boolean, duplicate string literal). Confirm with user.
Tirion prompts:
1. *"Implement the Fixer agent: given the file and its open Sonar issue keys filtered by ruleAllowlist, call Tirion with the exact issue list and the rule descriptions. Fixer may not edit test files (reject the diff if it does). The "before" full chrono suite result is cached per master sha (runs/state/suite-cache.json keyed by `git rev-parse <baseBranch>`), so it runs once per sha. Inside the fix loop use `npx jest --findRelatedTests <file>`; the full suite still runs after each fix. Before handoff run `checkEdit()` (sonarjs + /review) on the source file and block on new issues. If anything fails, revert and record why."*
2. *"Implement the Gatekeeper as two durable stages after fix. `gate`: create branch night-shift/<file-slug>, commit with trailers Night-Shift-Item and Tirion-Session, push, open a PR on lakshyaa-cmd/chrono (idempotent: reuse the existing PR for the item, found by branch or the Night-Shift-Item trailer); its output, saved before any polling, is {prNumber, headSha}. `ciWait` (new stage between gate and timeMachine): poll the same PR's CI SonarQube Cloud result via the Web API client, `api/qualitygates/project_status?pullRequest=<n>` and `api/issues/search?pullRequest=<n>` (backoff), checking the analysis is for headSha; a resume polls the saved PR and never opens a second one. If CI hasn't reported after 25 min, mark the PR 'unsure' (left open, listed under Needs your attention) and move on. Accept only if quality gate passes AND file coverage rose AND targeted issue keys are closed; log the closed issue keys. On a failed gate revert: close the PR, delete the branch, record the reason. If not, send back to Fixer once with the findings; on second failure close the PR, record reason. Write a delta-ledger entry: before/after coverage, issues closed, gate, links. The accept/reject decision is a small `defineCrew({ app, tasks })` with two tasks: `review` (reviewer agent: reads the Tirion /review text and the diff; `outputSchema` {verdict, findings[]}) and `decide` (gatekeeper agent, `context: ['review']`, also gets the Sonar results as input; `outputSchema` {accept, reason, sendBackToFixer}); kick it off with `executionId: <item id>-<attempt>`."*
3. *"Add 'reviewer minutes' estimate per PR (lines changed, files, sabotage score, gate) and a confidence level."*
**Done when:** 2 real PRs on the fork with Sonar decoration green; one deliberately bad change gets rejected and logged.
**Handoff:** PR links, rejection example, timings per file (needed to size the night run).

---

## Phase 5: Bug Time Machine + Reporter (via Tirion)  ☐
**Goal:** proof against real past bugs, and the morning report. **Time:** 4-5 h.
Tirion prompts:
1. *"Implement the Time Machine agent: find commits in chrono's history touching the file whose message matches /fix|bug/i (needs `git fetch --depth=2000`), for up to 5 of them check out the parent commit in a temporary git worktree, copy in the new test file, run it; a failing test there that passes on HEAD = 'would have caught this bug'. Record commit links. Clean up worktrees."*
2. *"Implement the Reporter: write runs/<date>/morning-report.md and a self-contained morning-report.html with sections in this order: What went wrong (crashes recovered, files given up, tests dropped, mutants missed, rate-limit stalls, with reasons) · Needs your attention (suspected bugs, low-confidence PRs) · What it did (merge-first list sorted by reviewer minutes, a verification chain per PR: Sonar picked the file (coverage, issues) → sonarjs + /review checked the edit → PR gate passed → issue keys closed, Sonar before/after ledger, sabotage totals, real bugs caught, resume timeline). Say plainly that Vortex isn't on SonarQube Cloud's Free plan, so edits are checked with eslint-plugin-sonarjs + Tirion /review and the PR's SonarQube Cloud scan. Max one screen above the fold. Also open/update one GitHub issue 'Night shift handover <date>' on the fork with the markdown."*
3. *"Generate a ~60 second spoken handover script from the report (plain sentences, what went wrong first) and save handover.aiff with macOS `say -o`. Optional: post a short summary + links to DISCORD_WEBHOOK_URL if set."*
**Done when:** a 3-file run produces all report outputs; voice note sounds fine; Time Machine finds ≥1 real bug or reports honestly none.
**Handoff:** sample report path, Time Machine results.

---

## Phase 6: Dry run, hardening, the real night  ☐  (Dec 21)
**Goal:** a clean 8-10 h unattended run logged in runs/. **Time:** afternoon + night.
1. 1-hour dry run on Gemini free tier: watch rate limits, cost, per-file time. Fix only blockers (via Tirion).
2. Set `nightshift.yml`: hours 9, maxFiles from measured throughput, budgetUsd cap.
3. Mac: plugged in, `caffeinate -dimsu npm run crew` (prevents sleep). No touching it.
4. During the run, once: `kill -9` and restart (record screen) to prove resume inside the real log.
5. Morning: check report, commit runs/<date>/ to the crew repo (not the state store).
**Done when:** ≥6 consecutive hours logged with timestamps, report generated, PRs open.
**Handoff:** run stats, issues to fix, best PR candidates.

---

## Phase 7: Video, upstream PRs, social, backup run  ☐  (Dec 22)
1. Video ≤2:50, captions: problem (15s) → Tirion building, with its sonarjs + /review checks (30s) → crew handoffs time-lapse (40s) → live kill + resume receipt (30s) → morning report + voice note + Time Machine reveal (40s) → PR with Sonar gate green (15s).
2. Pick the 1-2 best PRs and submit them to upstream `wanasit/chrono` following its contributing rules. No flooding.
3. Draft X + LinkedIn posts (clip of kill/resume + voice note), tag @SonarSource @FutureAGI_ @WeMakeDevs. User posts them.
4. Optional backup night run if the first one had problems.
5. README: what it does, agent roles, how to run, the pull-the-plug test, other AI tools used (Claude for planning/specs/review).

## Phase 8: Submit  ☐  (Dec 23, before 11:59 PM IST, aim for noon)
Checklist: public repo + MIT LICENSE + README (no secrets: run a quick secrets scan of git history) · SonarQube Cloud link, gate green on main · runs/ log ≥6h · video link · feedback form (Tirion + Omega) · social post links · Omega starred. Submit on the WeMakeDevs project page.
