# Phase 2b 3c-a: review fixes to send to Tirion

Not sent yet: Tirion's quota ran out first. Resume session `sess_77058b1c24637b05` with this text.

```
Review of your 3c-a diff. Same rules (PONYTAIL; edit only src/, test/ and scripts/; leave README.md, HANDOFF.md, PHASES.md, CLAUDE.md and docs/ alone; don't commit or push; never weaken, loosen or remove a test). Fix these:

(1) last-crash is deleted right after it is read, before the recovery count is stored, so a kill in between loses the crash. Remove the file only after the store update that saves the recovery count (or the 'crashed the crew twice' failure) has finished; when it names no unfinished run, remove it too. A crew killed between the update and the removal must not count the same crash twice: a crash is counted once per recorded crash (for example, keep the crash's identity with the run id in last-crash and in the run's metadata). Test both windows.
(2) An error thrown out of controller.dispatch or the startup worker reaches main()'s catch, which logs 'crashed' without a run id, and the `finally` has already cleared activeRunId. So that kind of crash is never counted and one bad stage can use up all 20 restarts. Clear activeRunId only when the dispatch or worker returned normally (or its error was handled), and have main()'s catch pass currentRunId() to logCrash for a crash (not for 'refused' or a ConfigLoadError). Reset it when runCrew starts. Test it.
(3) scripts/night.sh: a SIGTERM during `sleep 60` or during the supervisor call waits until that command ends. Run both the same way as the crew (background + wait) so the trap fires at once.
(4) validateSetup accepts a `.git` that is a file, then runCrew's own check throws a plain Error (exit 1, 20 restarts). Require a directory in validateSetup. The .git and model price checks left in runCrew duplicate validateSetup: keep one implementation, and whatever runCrew still throws for them must be a ConfigLoadError.
(5) logCrash and logRestart with an invalid start-time file write to runs/NaN-NaN-NaN. Use now() when the stored date is invalid. Test it.
(6) The item-loop hours line is wrong on a restart after the cap: it says 'before scout of item-1' even when item-1 is finished and item-3 was interrupted at fix. Name the first item that is not finished or given up, and its first stage that has not succeeded. Log one hours line per stop, and none when no work is left. Test: item-1 finished, item-2 stopped part way, restart after the cap.
(7) test/main.test.ts: 'returns 1 for a runtime error' now expects 2. Exit 2 is right for a missing .git, so give that test a correct name, and add back a real 'returns 1 for a runtime error' test through main() (for example a target whose origin is not the configured repo).
(8) Test the give-up branch's hours check: the second same-failure item near the cap logs 'stopped: hours cap reached before same-failure pause', does not wait and starts no new item. In 'ignores manual-kill recovery', also assert that the interrupted run ends succeeded.
(9) test/supervisor.test.ts only checks night.sh's text. Keep that, and add a test that runs the real scripts/night.sh in a temp dir with stub `node` and `npx` on PATH: SIGTERM to night.sh while the crew runs exits 130 within a few seconds and the stub crew is gone; the same during the restart sleep. Start it in its own process group (detached), because the trap does `kill 0`.

Then run `npx tsc --noEmit`, `npm test` and `npm run coverage`. Report what you changed for each number and any new lines left uncovered.
```
