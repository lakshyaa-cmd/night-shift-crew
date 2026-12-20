# Handoff log

Append one entry per session. Newest at the bottom. Keep each entry short.

Template:
```
## <date time IST>, Phase N, <done | partial | blocked>
- Did:
- Decisions:
- Numbers (coverage, timings, costs):
- Next session should:
- Blockers:
```

## Night-run checklist (Dec 21, before `npm run crew`)
- [ ] Clear `runs/state/` (it holds the saved start time and stage runs; left over, the crew thinks its hours are used up and skips done items). Keep `runs/<date>/` logs.
- [ ] Mac plugged in; start with `caffeinate -dimsu npm run crew` (idle sleep is 1 min).
- [ ] `../chrono` on `master`, `git status` clean.

## 2026-12-19 15:50 IST, Planning, done
- Did: read rules and rubric, ran two judge-panel reviews, picked the idea, target repo (chrono) and features. Forked chrono, created this repo, wrote CLAUDE.md / PHASES.md.
- Decisions: test-first Sonar crew + sabotage check + small Fixer + Bug Time Machine; Gemini API for Omega agents; Tirion writes the crew code; one PR per file on the fork.
- Next session should: Phase 0 (finish setup: Tirion login + doctor, Gemini key, SonarQube Cloud org + token, .env, clone both repos), then Phase 1.
- Blockers: none. Tirion installed.

## 2026-12-19 16:30 IST, Phase 0, done
- Did: verified `tirion doctor` all ok (v0.5.0, ChatGPT sign-in, gpt-6-luna); Node v24.22.3; both repos cloned (chrono on `master`); `.env` has GEMINI_API_KEY (API returns 200), SONAR_TOKEN (valid), SONAR_ORG=`lakshyaa-cmd`; added TIRION_VORTEX_* (token/org copied from Sonar keys, cloud=eu) + empty DISCORD_WEBHOOK_URL. `.env` is chmod 600, lives outside the repo.
- Decisions: Sonar region = **EU** (`sonarcloud.io`; token is invalid on `sonarqube.us`).
- Next session should: Phase 1. Set TIRION_VORTEX_PROJECT once chrono's project key exists.
- Blockers: none. Omega starred. Note for Phase 6: doctor says system idle sleep = 1 min, so `caffeinate` is required.

## 2026-12-20 03:50 IST, Phase 1, partial
- Did: Automatic Analysis OFF on both Sonar projects (API). `SONAR_TOKEN` GitHub secret on both repos. chrono: `test.yml` (Coveralls) replaced by `.github/workflows/sonar.yml` (`npm ci --ignore-scripts`, `npx jest --coverage`, sonarqube-scan-action, actions pinned to SHAs) + `sonar-project.properties` (sources=src, tests=test, lcov). Upstream `documentation.yml` disabled on the fork (no `documentation` branch, failed every push). Crew repo: same workflow (test step skipped until `package-lock.json` exists, runs `npm run coverage`) + properties + empty `src/` `test/`. Test PR chrono#1 got the Sonar decoration comment + `SonarCloud Code Analysis` check, then closed. `.env`: `TIRION_VORTEX_PROJECT=lakshyaa-cmd_chrono`. `gh` token now has `workflow` scope.
- Decisions: keep chrono (user chose it over rrule despite 93% overall coverage: 44 files <90% lines, 54 with branches <70%). Gate = built-in "Sonar way" on both projects (confirm on Discord).
- Numbers: project keys `lakshyaa-cmd_chrono`, `lakshyaa-cmd_night-shift-crew`. chrono baseline (local jest): lines 93.1%, branches 83.2%, 162 suites / 769 tests, **276 s locally** (CI ~2.5 min incl. scan). Sonar: coverage 90.5, line_coverage 93.3, ncloc 14 796, gate OK on both. Open issues 223 before CI (216 after test.yml removed): 191 `typescript:S7773` (Number.parseInt etc., behaviour-safe; prime Fixer candidate), 23 `S8786` (regex backtracking, NOT safe), 2 `S2871` (sort compare fn), 2 `S2699` (test without assertion), rest githubactions.
- 20 least-covered src files (lines % / branches % / uncovered lines):
  it/parsers/ITRelativeDateFormatParser 52.3/57.1/21 · ar/parsers/ARRelativeDateFormatParser 52.4/60.0/20 · it/parsers/ITTimeUnitCasualRelativeFormatParser 55.5/28.6/8 · it/parsers/ITTimeExpressionParser 56.3/14.3/14 · it/refiners/ITExtractYearSuffixRefiner 57.1/50.0/9 · it/refiners/ITUnlikelyFormatFilter 61.5/60.0/5 · it/refiners/ITMergeRelativeFollowByDateRefiner 66.7/50.0/6 · it/refiners/ITMergeRelativeAfterDateRefiner 66.7/75.0/5 · ar/refiners/ARMergeDateRangeRefiner 66.7/100/1 · it/parsers/ITCasualDateParser 68.8/53.8/10 · id/parsers/IDRelativeDateFormatParser 70.6/76.9/10 · zh/hant/parsers/ZHHantTimeExpressionParser 70.7/59.6/77 · ru/parsers/RUCasualTimeParser 79.3/81.3/6 · ru/parsers/RUTimeExpressionParser 80.0/53.8/6 · uk/parsers/UKTimeExpressionParser 80.0/60.0/6 · pt/constants 80.0/40.0/3 · it/parsers/ITMonthNameMiddleEndianParser 80.5/88.9/7 · it/constants 80.6/52.4/13 · uk/parsers/UKCasualTimeParser 80.6/83.3/6 · ar/parsers/ARTimeExpressionParser 80.7/70.5/16 (all under `src/locales/`).
- Next session should: (1) user: SonarQube Cloud › chrono › Administration › New Code → Reference branch `master` (no API on Cloud). (2) re-run `tirion vortex status` in `chrono/` once Vortex is enabled. Then Phase 2. Note for Phase 4: full chrono suite ~4.5 min locally, so the Fixer's before/after run costs ~9 min per file.
- Blockers: ~~Vortex not enabled for org `lakshyaa-cmd`~~ (resolved 2026-12-20: Vortex is a paid add-on, dropped from the plan). Discord: confirm "Sonar way" is the right gate.

## 2026-12-20 04:05 IST, Phase 1, done
- Decisions: user closed Phase 1 on green chrono CI + green Sonar gate; Vortex check skipped (org not entitled yet). Recheck `tirion vortex status` before Phase 3 (Tester needs Vortex for the rubric). New Code = reference branch is still a UI to-do for the user.

## 2026-12-20 04:35 IST, Phase 2, partial (prompts 1-4 done) + plan change
- Did: Tirion prompts 1-4 committed (`9b197ca` scaffold, `ef938ac` config, `bff90bf` timeline, `09c54f4` durable stages), each with its `Tirion-Session` trailer; 22 tests green, crew Sonar gate green. Review sent back: env loading at import (CI has no .env), timeline split across UTC midnight, restart <60 s after kill crashed, failed stage blocked forever, runtime journal refused to re-run the interrupted tool. Real `kill -9` mid-stage 3 + restart now resumes (scout/test skipped, sabotage re-ran once, 7/7 succeeded); a child-process SIGKILL test guards it. Claude bumped vitest to v5 (npm audit criticals in v3).
- Decisions: Omega design = one durable run per stage (`DurableRunController` + `DurableRunWorker` + `FileDurableRunStore`, `submitIfAbsent` keyed by item+stage, `journal: false`), plus a `defineCrew` review → decide inside the Gatekeeper (Phase 4). **Plan change (user): Vortex dropped** (paid add-on, Team/Enterprise + separate subscription; Free org can't get it). Replaced by eslint-plugin-sonarjs (crew repo only, never chrono's package.json) + Tirion `/review` before every handoff; real SonarQube Cloud scan on each PR via CI; `ciWait` becomes its own durable stage (PR number + head sha saved first, 25 min → "unsure"); `tirion vortex status` only logged; Fixer caches the "before" full suite per master sha and uses `jest --findRelatedTests` in loops. No local SonarQube Docker. PHASES 3-5, CLAUDE.md and README updated.
- Numbers: Tirion prompt 4 ≈ 23 min over 3 rounds, ≈ $0.10 total; test suite 22 s.
- Note: `sonar.newCode.referenceBranch=master` is in chrono's properties (`baf6f03`), but SonarQube Cloud logs "ignored because reference branch new code is not enabled for this organization", so New Code stays "previous version". PR analysis is unaffected.
- Note: a new night needs a fresh state: clear `runs/state/` before starting (it holds the persisted start time and stage runs); `runs/<date>/` logs stay.
- Next session should: Phase 2 prompts 5-7 (resume receipt + --dry-run + git cleanup, budget guard, tests), then the manual pull-the-plug check twice. `src/main.ts` is at 43% line coverage; keep it thin.
- Blockers: none.
