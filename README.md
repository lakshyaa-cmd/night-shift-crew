# Night Shift Crew

A team of AI agents that works overnight on a real open-source repo: for each weak file it writes tests, proves they catch bugs (planted ones and the repo's real past ones), fixes safe SonarQube issues, and opens one small SonarQube-approved PR. In the morning it leaves an honest shift-handover report.

Built for the WeMakeDevs **Night Shift** hackathon with **Tirion** (Sonar's coding agent) and **Omega** (Future AGI's agent framework).

> Work in progress: the crew, durability, resume receipt and budget guard work today. The stage agents still do placeholder work (Phases 3-5 in [PHASES.md](PHASES.md) fill them in).

## What the agents do
Seven Omega agents work as a team on one file at a time (one **work item**). Each finishes its step and hands its typed result to the next:

1. **Scout** picks the next weak file from SonarQube Cloud (low coverage, many open issues).
2. **Tester** has Tirion write tests for that file and keeps only tests that pass 3 times in a row.
3. **Saboteur** plants small bugs in the file, one at a time, and drops tests that catch none.
4. **Fixer** has Tirion fix the file's behaviour-safe Sonar issues; the full test suite runs before and after.
5. **Gatekeeper** opens one PR and accepts it only if the SonarQube quality gate passes.
6. **Bug Time Machine** runs the new tests against the repo's past bug-fix commits.
7. **Reporter** writes the morning shift-handover report.

## How it stays safe overnight
Each step of each work item is its own **durable run** in Omega (`DurableRunController` + `DurableRunWorker` + `FileDurableRunStore` in `runs/state/`), queued once with `submitIfAbsent`. After a `kill -9`, a restart skips finished steps, re-runs only the interrupted one, and cleans a half-finished git edit in the target repo.

How this relates to the organizers' cookbook recipes:
- **[39 · crash-safe workflow](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow):** the same goal (resume after `SIGKILL` without redoing finished steps). Recipe 39 does it with `defineWorkflow` + `AgentWorkflowRunner` checkpoints. The crew uses durable runs instead, one per step, because its work items are a queue of independent files rather than one graph.
- **[41 · nightly scheduled agent](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent):** the same queue-once idea (a night's step is queued once, even if the crew is started twice) and a worker that drains it. Recipe 41 starts from cron with the `omega durable-task due-run` CLI. The crew is started once per night by hand, from a restart loop, and uses the TypeScript API.

Every model and Tirion call's cost goes to `runs/state/spend.jsonl` as it returns; past `budgetUsd` the crew finishes its step, writes the report and stops.

## Setup
Needs Node.js 22.18+, git, the [GitHub CLI](https://cli.github.com/) (`gh auth login`) and [Tirion](https://www.tirioncode.com/docs/) signed in.

```bash
mkdir night-shift && cd night-shift
git clone https://github.com/lakshyaa-cmd/night-shift-crew.git
git clone https://github.com/lakshyaa-cmd/chrono.git      # the target repo, next to the crew
cd night-shift-crew && npm ci
cp .env.example .env && chmod 600 .env                     # fill in the keys (../.env also works)
```

Settings (target repo, hours, max files, budget, model, Sonar rule allowlist) are in [nightshift.yml](nightshift.yml).

## Run it
```bash
npm run crew:dry                  # print the resume receipt only; changes nothing
npm run night                     # the night run: restart loop under caffeinate; survives closing Terminal; output in runs/night.out; Ctrl-C stops it
npm test                          # unit + kill -9 tests
```
For a fresh night, clear `runs/state/` first. A run lock prevents two crews from running at once. The restart loop logs exits and stops after 20 crash-loop restarts (reset after a run lasts over 10 minutes). Stage/model failures retry up to three attempts with backoff. Each step is logged with a timestamp to `runs/<date>/timeline.log` (and `timeline.jsonl`).

**Pull-the-plug test:** start `npm run crew`, then kill it mid-step with `pkill -9 -f "src/main.ts"` (it matches both the `tsx` launcher and its `node` child, which holds the run lock; `pkill -f "tsx src/main.ts"` misses that child, and the restart is then refused), run `npm run crew:dry` to see the resume receipt (done-skipped / resumed / pending, time saved), then `npm run crew` again: it continues from the interrupted step and redoes nothing finished.

## SonarQube checks
SonarQube Cloud's **Free plan does not include Vortex** (SonarQube inside Tirion is a paid add-on). So every Tirion edit is checked locally with [eslint-plugin-sonarjs](https://github.com/SonarSource/SonarJS) and Tirion `/review`, and each PR gets the real SonarQube Cloud scan in CI; the crew only accepts a PR whose quality gate passes. Each PR in the morning report shows its verification chain: Sonar picked the file → sonarjs + `/review` checked the edit → PR gate passed → issue keys closed.

## AI tools used
- **Tirion** wrote the crew's code. Each code commit carries a `Tirion-Session` trailer; [docs/tirion-sessions.md](docs/tirion-sessions.md) lists every session with the commit and files it produced.
- **Claude** helped with planning, specs, Tirion prompts, CI config, docs and code review, and made the git commits (so those commits also carry a `Claude-Session` trailer).

## License
MIT, see [LICENSE](LICENSE).
