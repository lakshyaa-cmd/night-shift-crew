import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../crew/child-env.js";
import type { RunJest } from "./jest.js";

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]) => (await execFileAsync("git", args, { cwd, env: childEnv("git"), maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

export interface PastBug { commit: string; subject: string; caught: boolean; tests: string[]; note?: string }
export interface TimeMachineReport { checked: number; caught: number; bugs: PastBug[]; note?: string }

const BUG_FIX = /\b(fix|fixes|fixed|bug|bugfix)\b/i;

/**
 * The newest bug-fix commits that changed `sourceFile`, at most `limit`. A heuristic: the subject says fix or bug.
 * A repo's first commit has no "before" to replay, so it is never one.
 */
export async function bugFixCommits(target: string, sourceFile: string, limit: number): Promise<{ commit: string; subject: string }[]> {
  const log = await git(target, ["log", "--no-merges", "--format=%H%x09%P%x09%s", "--", sourceFile]);
  return log.split("\n").filter(Boolean).map((line) => {
    const [commit, parents, ...subject] = line.split("\t");
    return { commit: commit!, hasParent: !!parents, subject: subject.join("\t") };
  }).filter(({ subject, hasParent }) => hasParent && BUG_FIX.test(subject)).slice(0, limit).map(({ commit, subject }) => ({ commit, subject }));
}

async function runAt(target: string, commit: string, testPaths: string[], runJest: RunJest) {
  const dir = await mkdtemp(join(tmpdir(), "night-shift-tm-"));
  const tree = join(dir, "tree");
  try {
    await git(target, ["worktree", "add", "--detach", tree, commit]);
    await symlink(join(target, "node_modules"), join(tree, "node_modules"), "dir");
    for (const path of testPaths) {
      await mkdir(dirname(join(tree, path)), { recursive: true });
      await copyFile(join(target, path), join(tree, path));
    }
    return await runJest(tree, testPaths);
  } finally {
    await git(target, ["worktree", "remove", "--force", tree]).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Replays the new tests against the repo's past bug fixes for this file. A past bug counts as caught only if
 * some test fails on the commit before the fix (with the suite compiling) and passes on the fix itself.
 */
export async function runTimeMachine(target: string, sourceFile: string, testPaths: string[], runJest: RunJest, limit = 5): Promise<TimeMachineReport> {
  if ((await git(target, ["rev-parse", "--is-shallow-repository"])) === "true") {
    return { checked: 0, caught: 0, bugs: [], note: "target is a shallow clone: run `git fetch --unshallow` in it to check past bugs" };
  }
  await git(target, ["worktree", "prune"]);
  const bugs: PastBug[] = [];
  for (const { commit, subject } of await bugFixCommits(target, sourceFile, limit)) {
    const short = commit.slice(0, 7);
    const before = await runAt(target, `${commit}^`, testPaths, runJest);
    if (!before.ran) {
      bugs.push({ commit: short, subject, caught: false, tests: [], note: "tests do not compile before the fix (can't tell)" });
      continue;
    }
    const after = await runAt(target, commit, testPaths, runJest);
    const fixedBy = before.failedTitles.filter((title) => after.ran && !after.failedTitles.includes(title));
    bugs.push({ commit: short, subject, caught: fixedBy.length > 0, tests: fixedBy });
  }
  return { checked: bugs.length, caught: bugs.filter((bug) => bug.caught).length, bugs };
}
