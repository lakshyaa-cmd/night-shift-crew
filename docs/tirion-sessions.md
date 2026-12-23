# Tirion sessions

Every change to the crew's source and tests (`src/`, `test/`) was written by Tirion (Sonar's coding agent, v0.5.0). The one exception is `33816e3`, which only added empty `src/` and `test/` folders with the CI config. Claude wrote the Tirion prompts, reviewed each change and made the commits. Tirion's model was GPT-6 Luna (ChatGPT sign-in) up to `fe2b102` and for session `sess_77058b1c24637b05`, the first part of `cc5d2e1`. That quota ran out on 2026-12-23 at 01:29 IST, so from session `sess_b25f75ff29ef028d` on, the same day, Tirion ran on Claude Sonnet 5.6 (Claude Pro plan). This table is built from the `Tirion-Session` commit trailers:

```bash
TZ=Asia/Kolkata git log --date=format-local:'%Y-%m-%d %H:%M' --format='%h|%(trailers:key=Tirion-Session,valueonly)|%ad|%s' main
```

| Commit | Tirion session | Date (IST) | Change | Source, test and script files (config and package files not listed) |
|---|---|---|---|---|
| 9b197ca | `sess_056890748785fc41` | 2026-12-20 03:55 | feat: scaffold strict ESM TypeScript project with Omega and Vitest coverage | `src/main.ts`, `test/main.test.ts` |
| ef938ac | `sess_76dfd36172de06bc` | 2026-12-20 03:57 | feat: load and validate nightshift.yml config | `src/config.ts`, `test/config.test.ts` |
| bff90bf | `sess_077b1b8207ffefa5` | 2026-12-20 04:02 | feat: append-only timeline log with JSONL twin | `src/log/timeline.ts`, `test/timeline.test.ts` |
| 09c54f4 | `sess_206667f447d7b9c7` | 2026-12-20 04:32 | feat: durable seven-stage work items with kill -9 resume | `src/crew/stages.ts`, `src/main.ts`, `test/crew.test.ts` |
| 6925880 | `sess_75daabd4a84d35a6` | 2026-12-20 11:07 | feat: resume receipt, --dry-run, target repo cleanup on resume | `src/crew/receipt.ts`, `src/crew/stages.ts`, `src/main.ts`, `test/crew.test.ts` |
| 53e5554 | `sess_0d795dc4d4718423` | 2026-12-20 11:32 | feat: budget guard with a durable per-call spend ledger | `src/crew/budget.ts`, `src/crew/stages.ts`, `test/budget.test.ts`, `test/crew.test.ts` |
| 2ae7090 | `sess_43f8325738c92d25` | 2026-12-20 11:47 | fix: recover an interrupted report over budget; break receipt/stages import cycle | `src/crew/receipt.ts`, `src/crew/stage-names.ts`, `src/crew/stages.ts`, `test/crew.test.ts` |
| 47ec051 | `sess_3e4be4954629727d` | 2026-12-20 12:09 | feat: omega-sdk for agent/createOmega/tool; read .env from repo root first | `src/crew/stages.ts`, `src/main.ts`, `test/crew.test.ts`, `test/main.test.ts` |
| 074253e | `sess_3f8bfec1a5fe23e5` | 2026-12-20 12:56 | feat: crew run lock, crash log and restart supervisor (npm run night) | `scripts/night.sh`, `src/crew/stages.ts`, `src/log/crash.ts`, `src/log/supervisor.ts`, `src/main.ts`, `test/crew.test.ts`, `test/main.test.ts`, `test/supervisor.test.ts` |
| 3583362 | `sess_37271500af6273d7` | 2026-12-20 13:59 | feat: retry failed stages with backoff before giving up an item | `src/crew/receipt.ts`, `src/crew/stages.ts`, `test/crew.test.ts` |
| 955e11a | `sess_9e0630d7a8c14459` | 2026-12-20 14:34 | fix: run lock and supervisor hardening (Phase 2b prompt 2c) | `scripts/night.sh`, `src/crew/stages.ts`, `src/log/crash.ts`, `src/log/supervisor.ts`, `src/main.ts`, `test/crew.test.ts`, `test/main.test.ts`, `test/supervisor.test.ts` |
| 77fc0ca | `sess_5a0adbce7c25bcbd` | 2026-12-20 15:17 | fix: retry hardening (Phase 2b prompt 2d) | `src/crew/receipt.ts`, `src/crew/stage-success.ts`, `src/crew/stages.ts`, `src/main.ts`, `test/crew.test.ts`, `test/main.test.ts` |
| cf961d7 | `sess_5a0adbce7c25bcbd` | 2026-12-20 17:59 | fix: end the item loop with a labeled break at the hours cap (Sonar S2310) | `src/crew/stages.ts` |
| dcc0054 | `sess_fc7026dfd60d33d3` | 2026-12-20 18:46 | fix: budget hardening (Phase 2b prompt 3) | `nightshift.yml`, `src/config.ts`, `src/crew/budget.ts`, `src/crew/receipt.ts`, `src/crew/stages.ts`, `src/main.ts`, `test/budget.test.ts`, `test/config.test.ts`, `test/crew.test.ts`, `test/main.test.ts` |
| fe2b102 | `sess_72381f9bfc02eb36` | 2026-12-21 22:37 | feat: git safety in the target clone (Phase 2b prompt 4) | `src/crew/git.ts`, `src/crew/stages.ts`, `test/crew.test.ts`, `test/git.test.ts` |
| cc5d2e1 | `sess_77058b1c24637b05`, `sess_b25f75ff29ef028d` | 2026-12-23 14:14 | fix: lock, supervisor, crash recovery and setup checks (Phase 2b prompt 3c-a) | `scripts/night.sh`, `src/config.ts`, `src/crew/stages.ts`, `src/log/crash.ts`, `src/log/supervisor.ts`, `src/log/timeline.ts`, `src/main.ts`, `test/config.test.ts`, `test/crew.test.ts`, `test/main.test.ts`, `test/supervisor.test.ts` |
| dab4300 | `sess_0489eb04ca2e73ca` | 2026-12-23 14:39 | fix: budget refusals, per-call cap and the report after a budget stop (Phase 2b prompt 3c-b) | `src/crew/budget.ts`, `src/crew/receipt.ts`, `src/crew/stage-success.ts`, `src/crew/stages.ts`, `test/budget.test.ts`, `test/crew.test.ts` |
| f88e51d | `sess_3c47ddfb9189147f` | 2026-12-23 14:57 | feat: one redacted local-time timeline, scrubbed child env and run-log commits (Phase 2b prompt 6) | `src/crew/child-env.ts`, `src/crew/git.ts`, `src/crew/stages.ts`, `src/log/publish.ts`, `src/log/redact.ts`, `src/log/timeline.ts`, `src/main.ts`, `test/crew.test.ts`, `test/timeline.test.ts` |
| 9309290 | `sess_2fa7179dedd12b9d` | 2026-12-23 15:22 | fix: honest unbuilt stages, end of night, per-call refusals, fetch retries and safer log pushes (Phase 2b prompt 2b-R) | `src/crew/budget.ts`, `src/crew/child-env.ts`, `src/crew/git.ts`, `src/crew/receipt.ts`, `src/crew/stage-success.ts`, `src/crew/stages.ts`, `src/log/publish.ts`, `src/log/redact.ts`, `test/budget.test.ts`, `test/config.test.ts`, `test/crew.test.ts`, `test/git.test.ts`, `test/stage-work.ts`, `test/timeline.test.ts` |
| 564e47b | `sess_5e286b9dc0cc7b5c` | 2026-12-23 15:37 | feat: SonarQube Cloud client for coverage and issues (Phase 3 prompt 1) | `src/sonar/client.ts`, `test/sonar.test.ts` |
| 6f93475 | `sess_dc926418c6df7687` | 2026-12-23 15:44 | test: split the slow crew tests into three files that run in parallel | `test/crew-budget.test.ts`, `test/crew-helpers.ts`, `test/crew-recovery.test.ts`, `test/crew.test.ts` |
| 5c861d5 | `sess_9f7556b81dff923f` | 2026-12-23 15:59 | feat: Tirion wrapper with budget, saved sessions, rate-limit waits and a hard end time (Phase 3 prompt 3) | `src/config.ts`, `src/crew/budget.ts`, `src/sonar/client.ts`, `src/tirion.ts`, `test/config.test.ts`, `test/crew-budget.test.ts`, `test/crew-helpers.ts`, `test/crew-recovery.test.ts`, `test/main.test.ts`, `test/tirion.test.ts` |
| eb41d58 | `sess_b145a8716bbfac65` | 2026-12-23 16:17 | feat: sonarjs and Tirion review checks for every edit (Phase 3 prompt 3b) | `src/checks/review.ts`, `src/checks/sonarjs.ts`, `src/tirion.ts`, `test/checks.test.ts`, `test/main.test.ts`, `test/tirion.test.ts` |

Before submission, the session transcripts will be exported to `docs/tirion-sessions/<id>.md`, with secrets removed (PHASES.md Phase 7 step 6). Add a row for each new Tirion commit.
