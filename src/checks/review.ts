import { defaultGitDependencies, type GitDependencies } from "../crew/git.js";
import { runTirion, type TirionDependencies } from "../tirion.js";
import { newIssues, sonarjsCheck, type Issue } from "./sonarjs.js";

const PROMPTS = [
  "/review",
  'Reply with only JSON: {"blocking":[{"file":"","line":0,"message":""}]}. blocking lists real bugs only; empty if none.',
];

export interface Finding { file: string; line: number; message: string }

export interface ReviewRequest { chronoDir: string; item: string; stage: string; durableRunId: string }

export type CheckDependencies = TirionDependencies & { git?: GitDependencies };

function parseBlocking(text: string): Finding[] {
  let value: unknown;
  // One code fence around the whole answer is allowed; any other text beside the JSON is not.
  const fenced = /^```(?:json)?\r?\n([\s\S]*)\n```$/.exec(text.trim());
  try { value = JSON.parse(fenced ? fenced[1]! : text); }
  catch { value = undefined; }
  const blocking = (value as { blocking?: unknown } | null | undefined)?.blocking;
  const isFinding = (entry: unknown) => {
    const finding = entry as Partial<Finding> | null;
    return typeof finding?.file === "string" && typeof finding.line === "number" && typeof finding.message === "string";
  };
  if (!Array.isArray(blocking) || !blocking.every(isFinding)) throw new Error(`tirion review did not answer with the asked JSON: ${text.slice(0, 500)}`);
  return blocking as Finding[];
}

/** Tirion /review of the uncommitted changes, in mode ask. */
export async function tirionReview(request: ReviewRequest, deps: CheckDependencies): Promise<{ blocking: Finding[]; sessionId: string }> {
  const { chronoDir, item, stage, durableRunId } = request;
  const git = (args: string[]) => (deps.git ?? defaultGitDependencies).exec("git", ["--literal-pathspecs", ...args], chronoDir);
  // src and test are what commitStage commits.
  const added = (await git(["ls-files", "--others", "--exclude-standard", "-z", "--", "src", "test"])).split("\0").filter(Boolean);
  try {
    // A git diff leaves untracked files out; intent-to-add puts them in.
    if (added.length) await git(["add", "-N", "--", ...added]);
    // Its own run id: the stage must not find the review's session when it resumes its own.
    const result = await runTirion({ cwd: chronoDir, prompts: PROMPTS, mode: "ask", item, stage, durableRunId: `${durableRunId}:review` }, deps);
    return { blocking: parseBlocking(result.text), sessionId: result.sessionId };
  } finally {
    if (added.length) await git(["reset", "-q", "--", ...added]);
  }
}

/** sonarjs first; the paid review runs only when the edit added no sonarjs issue. */
export async function checkEdit(
  request: ReviewRequest & { files: string[]; before: Issue[] },
  deps: CheckDependencies,
): Promise<{ ok: boolean; issues: Issue[]; blocking: Finding[]; sessionId?: string }> {
  const issues = newIssues(request.before, await sonarjsCheck(request.chronoDir, request.files));
  if (issues.length) return { ok: false, issues, blocking: [] };
  const review = await tirionReview(request, deps);
  return { ok: review.blocking.length === 0, issues, ...review };
}
