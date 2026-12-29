# Night Shift Crew

A team of AI agents that works overnight on a real open-source TypeScript repo. For each weakly tested file it writes Jest tests, keeps only the ones that pass three runs in a row, and then checks whether they are any good: it plants small bugs to see if the tests catch them, and replays the repo's real past bug fixes to see if the tests would have caught those. In the morning it leaves a short report with the numbers and anything that looked like a real bug.

The target repo is a fork of [chrono](https://github.com/wanasit/chrono), a natural-language date parser with about 1,200 commits of history.

## Status
- **Built and tested:** Scout, Tester, Saboteur, Bug Time Machine and Reporter, written for Gemini through [Omega](https://github.com/future-agi/omega) and tested end to end with a stand-in model. Crash recovery, the resume receipt and the budget guard. `npm run eval` scores any test file with the same metrics, with no model.
- **Not built yet:** Fixer (fix safe SonarQube issues) and Gatekeeper (open one PR and accept it only if the SonarQube quality gate passes). Both report `not built` in the log.
- **Not done yet:** a full run on Gemini. The first tries (Dec 29, 2026) stopped at Scout, because Gemini 2.5 Flash is closed to new API keys, and then at the Tester, because each call could write only 1,024 tokens. Both are fixed; until a night finishes, the only real numbers below are a baseline from chrono's own tests.

## How it works
```mermaid
flowchart LR
  subgraph item["One work item = one source file"]
    direction LR
    S[Scout] --> T[Tester] --> SA[Saboteur] --> F[Fixer] --> G[Gatekeeper] --> TM[Bug Time Machine] --> R[Reporter]
  end
  Sonar[(SonarQube Cloud)] -. coverage per file .-> S
  T <-. write, then repair .-> M[[Gemini via Omega]]
  T -- Jest x3 --> Repo[(target repo)]
  SA -- one planted bug at a time --> Repo
  TM -- git worktree at each past fix --> Repo
  R --> Out[/morning-report.md + dashboard.html + voice summary/]
  Store[(durable run store, runs/state)] --- item
  classDef todo stroke-dasharray: 5 5,color:#888
  class F,G todo
```

Each stage is an Omega agent with one tool, and each stage of each item is its own durable run, so a crash or `kill -9` resumes at the interrupted stage without redoing finished ones.

1. **Scout** picks the next source file from SonarQube Cloud: most uncovered lines first, then lowest coverage. A re-run of the same item gets the same file. With `coverageSource: jest` in nightshift.yml it reads the same numbers from one local Jest coverage run of the target instead, for a repo with no SonarQube Cloud project; the run happens once a night and is kept in `runs/state/coverage.json`.
2. **Tester** gives the model the source file and an existing test from the same folder as a style example. It saves the answer as `test/night-shift/<path>.test.ts` and runs it three times. Failures go back to the model for repair (twice at most), and a test that fails only sometimes is marked flaky, with the model asked to delete it. The file is kept only if all of it passes three runs in a row; otherwise it is deleted. The model may fix a wrong test, but must never change an expectation to match the code's output: if the output looks wrong, it deletes the test and writes `// SUSPECTED BUG:` instead, and that line goes to the report. The Tester may only add test files; the crew checks that `src/` is untouched, then commits.
3. **Saboteur** parses the source file with the TypeScript compiler and plants one small bug at a time: `<` to `<=`, `===` to `!==`, `&&` to `||`, `+` to `-`, a number plus one, `true` to `false`, or a negated `if`. A planted bug is *caught* if a test fails, or if the tests hang on it for 2 minutes (as mutation testing tools count it). Bugs that stop the file compiling are counted apart. The original file is always written back, also on Ctrl-C, and checked with `git diff`.
4. **Bug Time Machine** finds the commits to this file whose message says "fix" or "bug" (a heuristic, so a "fix typo" commit counts too, and history from before a rename is missed). For each one it checks out the commit before the fix and the fix itself in a temporary git worktree, copies in the new tests, and runs them. A past bug counts as caught only if a test fails before the fix and passes after it.
5. **Reporter** adds the item to `runs/<date>/morning-report.md`: what went wrong first, then suspected bugs, then the totals and a row per file. A file whose stage gave up still gets its line, with the reason. When an item stops before the Reporter, even at Scout, the crew writes the report itself at the end of the night, from a local template with no model. Each stage reads its input from its own durable run, never from the model's copy of it, so a model can't change a file name or a score on the way.
   Next to the report it writes `dashboard.html`, one self-contained page with the night's numbers, the suspected bugs, a coverage bar per file and the timeline, and `spoken-summary.txt`, the same news in a few sentences. At the end of the night on a Mac it also records that summary as `voice-summary.m4a` with the built-in `say` voice, free and offline, and the page plays it. In any browser the page's **Read it to me** button reads the summary aloud. `npm run dashboard -- runs/<date> --open` rebuilds the page and the voice for any night, with no model.

## Metrics
| Metric | What it tells you |
|---|---|
| Line coverage from the new tests alone | How much of the file the tests run. Easy to make high with weak tests. |
| Stability | Only tests that passed 3 runs in a row are kept. Flaky tests removed are counted. |
| Mutation score | Planted bugs caught / planted bugs that compiled. Shows whether the tests check results, not just run code. |
| Past bugs caught | Real bug fixes from the repo's history that the tests would have caught. |
| Cost | Model spend per file, from the spend ledger. |

**Baseline: chrono's own tests** (`npm run eval`, Dec 29, 2026; 20 planted bugs and up to 5 past fixes per file, the same counts a night uses):

| File | Tests | Line coverage | Mutation score | Past bugs caught |
|---|---|---|---|---|
| `it/parsers/ITRelativeDateFormatParser.ts` | `it_relative.test.ts` | 52% | 41% (7/17) | 0/1 |
| `it/parsers/ITTimeExpressionParser.ts` | `it_time_exp.test.ts` | 56% | 15% (3/20) | 0/1 |
| `ar/parsers/ARTimeExpressionParser.ts` | `ar_time_exp.test.ts` | 77% | 53% (8/15) | none found |
| `zh/hant/parsers/ZHHantTimeExpressionParser.ts` | `zh_hant_time_exp.test.ts` | 70% | 42% (5/12) | 2/3 |

The Italian time parser shows why coverage alone misleads: the existing tests run 56% of its lines but catch only 3 of 20 planted bugs. These four files are the first targets for a night run, and their rows are the numbers to beat.

To score a file yourself:
```bash
npm run eval -- --target ../chrono --file src/locales/it/parsers/ITTimeExpressionParser.ts --tests test/it/it_time_exp.test.ts
```

## How it stays safe overnight
Each step of each work item is its own **durable run** in Omega (`DurableRunController` + `DurableRunWorker` + `FileDurableRunStore` in `runs/state/`), queued once with `submitIfAbsent`. After a `kill -9`, a restart skips finished steps and re-runs only the interrupted one. Before each step the crew puts the item's branch in the target repo back to a known commit (`git checkout -f -B`, then `git clean -fd -- src test`), so a half-written test file never survives a crash.

How this relates to the organizers' cookbook recipes:
- **[39 · crash-safe workflow](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow):** the same goal (resume after `SIGKILL` without redoing finished steps). Recipe 39 does it with `defineWorkflow` + `AgentWorkflowRunner` checkpoints. The crew uses durable runs instead, one per step, because its work items are a queue of independent files rather than one graph.
- **[41 · nightly scheduled agent](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent):** the same queue-once idea (a night's step is queued once, even if the crew is started twice) and a worker that drains it. Recipe 41 starts from cron with the `omega durable-task due-run` CLI. The crew is started once per night by hand, from a restart loop, and uses the TypeScript API.

Each model call's cost goes to `runs/state/spend.jsonl` as it returns. A stage makes one model call to start its tool; a stage whose work fails returns `failed` at once rather than letting the model call the tool again, and the crew retries it (three attempts with backoff). A model answer that no retry can change (a bad key, a model that is gone, spent quota) stops the night at once, with the reason in the timeline and the report. Each call may write up to 16,384 tokens (Omega's default for an undeclared route is 1,024, too few for a test file), and an answer cut off mid-stream is tried once more at once with twice the room. The Tester's calls to write and repair tests go through the same guard. `maxCallUsd` is the most one call may cost: the crew stops before any stage or model call that could take spend past `budgetUsd` (spent + `maxCallUsd` > budget), then writes only the report, from a local template with no model, and exits. Omega also enforces `maxCallUsd` on every call. (`src/tirion.ts` is the Tirion wrapper from the hackathon build; no stage uses it.)

A night ends only on the hours cap, the budget, a stop signal, or when no work is left; `maxFiles` is just an upper bound. A failing `git fetch` is retried with backoff for about 30 minutes, never past the hours cap.

## Setup
Needs Node.js 22.18+ and git. The target repo must be a full clone (not `--depth 1`), because the Bug Time Machine reads its history.

```bash
mkdir night-shift && cd night-shift
git clone https://github.com/lakshyaa-cmd/night-shift-crew.git
git clone https://github.com/lakshyaa-cmd/chrono.git      # the target repo, next to the crew
(cd chrono && npm ci)
cd night-shift-crew && npm ci
cp .env.example .env && chmod 600 .env                     # the model's key, SONAR_TOKEN, SONAR_ORG (../.env also works)
```

Settings are in [nightshift.yml](nightshift.yml): target repo, hours, max files, budget, the most one model call may cost (`maxCallUsd`), the model, and how many bugs the Saboteur plants per file. It ships with `model: google:gemini-3.5-flash-lite`, which needs `GEMINI_API_KEY`. A Claude model such as `model: claude:claude-sonnet-5-5` needs `ANTHROPIC_API_KEY` (from a Claude Console account with credits); on Claude the crew sets a thinking effort on each call (medium for the writer, low for the stages), so thinking can't use up the room meant for the answer, and turns off Omega's hosted web tools. `model: scripted` needs no keys and runs every stage as `not built`.

## Run it
```bash
npm test                          # unit, end-to-end and kill -9 tests (no keys needed)
npm run eval -- --file <src> --tests <test>   # score existing tests, no model
npm run crew:dry                  # print the resume receipt only; changes nothing
npm run crew                      # one night in the foreground
npm run night                     # macOS: restart loop under caffeinate; output in runs/night.out
```
For a fresh night, clear `runs/state/` first. Each item works on its own `night-shift/<date>-<item>` branch in the target repo; nothing is pushed there. Each event goes to `runs/<date>/timeline.log`, with secrets redacted. On a real run the crew commits `runs/<date>/` in its own repo and pushes it when it is on `main`, so the push times show when the log was written.

**Pull-the-plug test** (set `model: scripted` first, so no keys are needed): start `npm run night`, kill the crew mid-step with `pkill -9 -f "src/main.ts"`, run `npm run crew:dry` to see the resume receipt, then let the loop restart. It continues from the interrupted step and redoes nothing finished.

## Project history
**Hackathon build (Dec 19-23, 2026).** Built for the WeMakeDevs Night Shift hackathon. [Tirion](https://www.tirioncode.com/docs/) (Sonar's coding agent) wrote the crew's source and tests from prompts, and Claude Code acted as tech lead: specs, prompts, reviews, CI and docs. Each of Tirion's commits carries a `Tirion-Session` trailer. By the close, the durable crew, resume receipt and budget guard worked, and every stage reported `not built`. The plans, prompts, session list and reviews from that week are in [docs/hackathon/](docs/hackathon/).

**After the hackathon (from Dec 29, 2026).** Tirion's quota had run out, so Claude Code wrote the working stages, the writer agent on Gemini, the eval command and their tests (`src/work/`, `src/eval.ts`, `test/work.test.ts`, `test/crew-real.test.ts`). Those commits carry a `Co-Authored-By: Claude` trailer.

## SonarQube Cloud projects
- Crew: [lakshyaa-cmd_night-shift-crew](https://sonarcloud.io/project/overview?id=lakshyaa-cmd_night-shift-crew)
- Target fork: [lakshyaa-cmd_chrono](https://sonarcloud.io/project/overview?id=lakshyaa-cmd_chrono)

## License
MIT, see [LICENSE](LICENSE).
