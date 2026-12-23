import { dirname, relative, resolve } from "node:path";
import type { GitDependencies } from "../crew/git.js";
import { appendTimelineEvent, localIso } from "./timeline.js";

/** Commits only the night's run folder in the crew repo, and pushes it from main when only run logs are unpushed. Never throws for git. */
export async function publishRunLog(runDir: string, now: () => Date, exec: GitDependencies["exec"]): Promise<void> {
  const root = dirname(dirname(resolve(runDir)));
  const path = relative(root, resolve(runDir));
  try {
    await exec("git", ["add", "--", path], root);
    if (!(await exec("git", ["status", "--porcelain", "--", path], root))) return;
    await exec("git", ["commit", "-m", `run log ${localIso(now())} [skip ci]`, "--", path], root);
    const note = (text: string) => appendTimelineEvent(runDir, { agent: "crew", step: "run-log", note: text }, now);
    const branch = await exec("git", ["branch", "--show-current"], root);
    if (branch !== "main") return await note(`run log committed on ${branch}, not pushed`);
    // -m and --no-renames, so a merge or a file moved into runs/ cannot hide a code change.
    const unpushed = await exec("git", ["log", "-m", "--no-renames", "--name-only", "--format=", "origin/main..HEAD"], root);
    if (unpushed.split("\n").some((file) => file && !file.startsWith("runs/"))) return await note("run log not pushed: unpushed code commits");
    await exec("git", ["push", "origin", "main"], root);
  } catch (error) {
    await appendTimelineEvent(runDir, { agent: "crew", step: "run-log", note: `run log not published: ${error instanceof Error ? error.message : String(error)}` }, now);
  }
}
