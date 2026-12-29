# Night Shift Crew

A team of AI agents that works overnight on a real open-source repo: for each weak file it writes tests, proves they catch bugs (planted ones and the repo's real past ones), fixes safe SonarQube issues, and opens one small SonarQube-approved PR. In the morning it leaves an honest shift-handover report.

Built for the WeMakeDevs **Night Shift** hackathon with **Tirion** (Sonar's coding agent) and **Omega** (Future AGI's agent framework).

> Work in progress: the crew, durability, resume receipt and budget guard work today. No stage is built yet: each one reports `not built` in the log and receipt (Phases 3-5 in [PHASES.md](PHASES.md) fill them in). Until Scout is built a night runs one item and ends with `no more files: scout not built`.

## What the agents do
Seven Omega agents work as a team on one file at a time (one **work item**). Each finishes its step and hands its typed result to the next (today the handoff passes through the model's answer; Phase 2b prompt 5 moves it into code):

1. **Scout** picks the next weak file from SonarQube Cloud (low coverage, many open issues).
2. **Tester** has Tirion write tests for that file and keeps only tests that pass 3 times in a row.
3. **Saboteur** plants small bugs in the file, one at a time, and drops tests that catch none.
4. **Fixer** has Tirion fix the file's behaviour-safe Sonar issues; the full test suite runs before and after.
5. **Gatekeeper** opens one PR and accepts it only if the SonarQube quality gate passes.
6. **Bug Time Machine** runs the new tests against the repo's past bug-fix commits.
7. **Reporter** writes the morning shift-handover report.

## How it stays safe overnight
Each step of each work item is its own **durable run** in Omega (`DurableRunController` + `DurableRunWorker` + `FileDurableRunStore` in `runs/state/`), queued once with `submitIfAbsent`. After a `kill -9`, a restart skips finished steps, re-runs only the interrupted one, and restores tracked files the interrupted step changed in the target repo (`git checkout -- .`). A full per-item reset of the target branch, including new untracked files, comes with Phase 2b prompt 4.

How this relates to the organizers' cookbook recipes:
- **[39 · crash-safe workflow](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow):** the same goal (resume after `SIGKILL` without redoing finished steps). Recipe 39 does it with `defineWorkflow` + `AgentWorkflowRunner` checkpoints. The crew uses durable runs instead, one per step, because its work items are a queue of independent files rather than one graph.
- **[41 · nightly scheduled agent](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent):** the same queue-once idea (a night's step is queued once, even if the crew is started twice) and a worker that drains it. Recipe 41 starts from cron with the `omega durable-task due-run` CLI. The crew is started once per night by hand, from a restart loop, and uses the TypeScript API.

Each model call's cost goes to `runs/state/spend.jsonl` as it returns. The Tirion wrapper (`src/tirion.ts`, not used by any stage yet) records each call there too: the part a subscription covered is stored but not counted as spend, and the session id is saved in `runs/state/tirion-sessions.jsonl` as soon as Tirion prints it, so a killed call can be resumed. It waits out rate limits, never past the hours cap, and starts no call after `tirionUntil`. It resumes a call that stopped because a command needed approval (twice at most), and before a call it kills any Tirion that a killed crew left running. `maxCallUsd` is the most one call may cost: the crew stops before any stage or model call that could take spend past `budgetUsd` (spent + `maxCallUsd` > budget), then runs only the report, on a local template (no model) (the log says so), and exits. Omega also enforces `maxCallUsd` on every call: while the night is still under budget, a call it refuses is a failed attempt with the usual retries and give-up, and the night goes on to the next item.

A night ends only on the hours cap, the budget, a stop signal, or when no work is left; `maxFiles` is just an upper bound. A failing `git fetch` is retried with backoff for about 30 minutes, never past the hours cap.

## Setup
Needs Node.js 22.18+, git, the [GitHub CLI](https://cli.github.com/) (`gh auth login`) and [Tirion](https://www.tirioncode.com/docs/) signed in.

```bash
mkdir night-shift && cd night-shift
git clone https://github.com/lakshyaa-cmd/night-shift-crew.git
git clone https://github.com/lakshyaa-cmd/chrono.git      # the target repo, next to the crew
cd night-shift-crew && npm ci
cp .env.example .env && chmod 600 .env                     # fill in the keys (../.env also works)
```

Settings (target repo, hours, max files, budget, per-call margin `maxCallUsd`, model, Sonar rule allowlist, sabotage mutants, and Tirion's provider, model and the time its approval ends) are in [nightshift.yml](nightshift.yml).

## Run it
```bash
npm run crew:dry                  # print the resume receipt only; changes nothing
npm run night                     # macOS only (uses caffeinate). The night run: restart loop under caffeinate; survives closing Terminal; output in runs/night.out; Ctrl-C stops it
npm test                          # unit + kill -9 tests
```
For a fresh night, clear `runs/state/` first. A run lock prevents two crews from running at once. The restart loop logs exits and stops after 20 crash-loop restarts (reset after a run lasts over 10 minutes). Stage/model failures retry up to three attempts with backoff. Each step is logged to `runs/<date>/timeline.log`, one line per event, in local time with the UTC offset; secrets are redacted from the log and from errors, and child processes get no provider or Sonar keys and no webhooks (GitHub tokens reach only `gh` and `git push`). On a real run (not `--demo`, not `model: scripted`), at the end of a stage (at most every 30 minutes) and once more when the run ends, the crew commits only `runs/<date>/` in its own repo and, when on `main` with no unpushed code commits, pushes it, so GitHub's push times show the log was written during the night. A failed or skipped push is logged and the run continues.

**Pull-the-plug test** (needs no API keys while `nightshift.yml` has `model: scripted`): start `npm run night`, then kill the crew mid-step with `pkill -9 -f "src/main.ts"` (it matches both the `tsx` launcher and its `node` child, which holds the run lock; `pkill -f "tsx src/main.ts"` misses that child, and the restart is then refused). A manual `npm run crew` during the supervisor's 60 s sleep makes it exit 3 and stop. Run `npm run crew:dry` to see the resume receipt (done-skipped / resumed / pending, time saved), then let `npm run night` restart: it continues from the interrupted step and redoes nothing finished.

## SonarQube checks
SonarQube Cloud's **Free plan does not include Vortex** (SonarQube inside Tirion is a paid add-on). So every Tirion edit is checked locally with [eslint-plugin-sonarjs](https://github.com/SonarSource/SonarJS) and Tirion `/review`, and each PR gets the real SonarQube Cloud scan in CI; the crew only accepts a PR whose quality gate passes. Each PR in the morning report shows its verification chain: Sonar picked the file → sonarjs + `/review` checked the edit → PR gate passed → issue keys closed.

## AI tools used
- **Tirion** (Sonar's coding agent, v0.5.0) wrote all of the crew's source and tests (`src/`, `test/`, `scripts/`). Each of those commits carries a `Tirion-Session` trailer, and [docs/tirion-sessions.md](docs/tirion-sessions.md) lists every session with its commit and the source, test and script files it changed. The one exception is `33816e3`, which only added empty folders and the CI config. Its model was GPT-6 Luna (ChatGPT sign-in) up to `fe2b102` and for the first part of `cc5d2e1`. When that quota ran out on 2026-12-23, Tirion switched to Claude Sonnet 5.6 (Claude Pro plan) for the rest of `cc5d2e1` and that day's later commits.
- **Claude (Claude Code)** acted as tech lead: specs and Tirion prompts ([docs/phase-2b-tirion-prompts.md](docs/phase-2b-tirion-prompts.md)), CI and Sonar config, docs, code review (including Claude subagents stress-testing the crew, see [docs/reviews/](docs/reviews/)), and running git. That is why many commits also carry a `Claude-Session` trailer; those links are private to the author. Claude Code wrote none of the crew's source code (on 2026-12-23 a Claude model did write code, but only as the model inside Tirion). The ponytail plugin (a smallest-change coding style) was used in those Claude sessions.
- **Gemini** is the model the Omega agents run on at night (`GEMINI_API_KEY`); it is a runtime dependency, not a coding tool.

## SonarQube Cloud projects
- Crew: [lakshyaa-cmd_night-shift-crew](https://sonarcloud.io/project/overview?id=lakshyaa-cmd_night-shift-crew)
- Target fork: [lakshyaa-cmd_chrono](https://sonarcloud.io/project/overview?id=lakshyaa-cmd_chrono)

## License
MIT, see [LICENSE](LICENSE).
