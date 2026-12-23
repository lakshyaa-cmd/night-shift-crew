import { dirname, relative, resolve } from "node:path";
import type { GitDependencies } from "../crew/git.js";
import { appendTimelineEvent, localIso } from "./timeline.js";

/** Commits only the night's run folder in the crew repo, and pushes it from main. Never throws for git. */
export async function publishRunLog(runDir: string, now: () => Date, exec: GitDependencies["exec"]): Promise<void> {
  const root = dirname(dirname(resolve(runDir)));
  const path = relative(root, resolve(runDir));
  try {
    await exec("git", ["add", "--", path], root);
    if (!(await exec("git", ["status", "--porcelain", "--", path], root))) return;
    await exec("git", ["commit", "-m", `run log ${localIso(now())} [skip ci]`, "--", path], root);
    if ((await exec("git", ["branch", "--show-current"], root)) === "main") await exec("git", ["push", "origin", "main"], root);
  } catch (error) {
    await appendTimelineEvent(runDir, { agent: "crew", step: "run-log", note: `run log not published: ${error instanceof Error ? error.message : String(error)}` }, now);
  }
}
