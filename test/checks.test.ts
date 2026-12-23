import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { checkEdit, tirionReview, type CheckDependencies } from "../src/checks/review.js";
import { newIssues, sonarjsCheck, type Issue } from "../src/checks/sonarjs.js";
import { findTirionSession } from "../src/tirion.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

async function tempDir(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "night-shift-checks-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

// The sonarjs problem is the identical comparison. The rest is what rules that want type information look at.
const PROBLEM = `export function same(a: number, list: string[]): boolean {
  list.sort();
  delete list[0];
  const found = list.indexOf("x") >= 0;
  return found || (a > 1 && a > 1);
}
`;

describe("sonarjsCheck", () => {
  it("finds a real problem, without the target's config or type information", async () => {
    const root = await tempDir({
      "src/a.ts": PROBLEM,
      "eslint.config.js": "throw new Error('the target config was loaded');\n",
    });
    expect(await sonarjsCheck(root, ["src/a.ts"])).toContainEqual(
      { rule: "sonarjs/no-identical-expressions", file: "src/a.ts", line: 5, message: expect.any(String) },
    );
  });

  it("is not silenced by inline comments, and does not report them", async () => {
    const root = await tempDir({ "src/a.ts": `/* eslint-disable */\n// eslint-disable-next-line other/rule\n${PROBLEM}` });
    const issues = await sonarjsCheck(root, [join(root, "src/a.ts")]);
    expect(issues.map((issue) => issue.rule)).toContain("sonarjs/no-identical-expressions");
    expect(issues.every((issue) => issue.rule.startsWith("sonarjs/"))).toBe(true);
  });

  it("reports a parse error as an issue", async () => {
    const root = await tempDir({ "src/bad.ts": "export const = ;\n" });
    expect(await sonarjsCheck(root, ["src/bad.ts"])).toEqual([{ rule: "parse-error", file: "src/bad.ts", line: 1, message: expect.any(String) }]);
  });

  it("throws for a file ESLint ignores or cannot find, and lints nothing for no files", async () => {
    const root = await tempDir({ "node_modules/x/a.ts": PROBLEM, "notes.txt": "hi\n", "src/a.ts": PROBLEM });
    await expect(sonarjsCheck(root, ["node_modules/x/a.ts"])).rejects.toThrow("ignores");
    await expect(sonarjsCheck(root, ["notes.txt"])).rejects.toThrow("ignores");
    await expect(sonarjsCheck(root, ["src/missing.ts"])).rejects.toThrow("src/missing.ts");
    expect(await sonarjsCheck(root, [])).toEqual([]);
  });
});

describe("newIssues", () => {
  const issue = (line: number, extra: Partial<Issue> = {}): Issue => ({ rule: "r", file: "a.ts", line, message: "m", ...extra });

  it("ignores moved code but counts a second copy", () => {
    expect(newIssues([issue(1)], [issue(40)])).toEqual([]);
    expect(newIssues([issue(1, { message: "same as line 3" })], [issue(9, { message: "same as line 11" })])).toEqual([]);
    expect(newIssues([issue(1)], [issue(1), issue(8)])).toEqual([issue(8)]);
    expect(newIssues([issue(1), issue(2)], [issue(2)])).toEqual([]);
  });

  it("treats another rule, file or message as new", () => {
    const after = [issue(1, { rule: "s" }), issue(1, { file: "b.ts" }), issue(1, { message: "n" })];
    expect(newIssues([issue(1)], after)).toEqual(after);
  });
});

// Saves its arguments and what git diff shows during the call, then answers as plan.json says.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const dir = __dirname;
const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8"));
const diff = execFileSync("git", ["diff", "--name-only"], { encoding: "utf8" });
fs.writeFileSync(path.join(dir, "call.json"), JSON.stringify({ args: process.argv.slice(2), diff }));
if (plan.exit) process.exitCode = plan.exit;
else process.stdout.write(JSON.stringify({ outcome: { status: "completed" }, session_id: "sess_r", final_text: plan.text, provider: "claude_code" }));
`;

const run = promisify(execFile);
const NONE = '{"blocking":[]}';

async function setup(plan: { text?: string; exit?: number }) {
  const bin = await tempDir({ tirion: FAKE, "plan.json": JSON.stringify(plan) });
  await chmod(join(bin, "tirion"), 0o755);
  const repo = await tempDir({ "src/old.ts": "export const old = 1;\n", ".gitignore": "*.log\n" });
  const git = async (...args: string[]) => (await run("git", args, { cwd: repo })).stdout;
  await git("init", "-q");
  await git("add", "-A");
  await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  await mkdir(join(repo, "test"));
  await writeFile(join(repo, "test/[new] a.test.ts"), "export const fresh = 1;\n");
  await writeFile(join(repo, "src/debug.log"), "ignored\n");
  await writeFile(join(repo, "outside.txt"), "not the crew's\n");
  const status = () => git("status", "--porcelain", "--untracked-files=all");
  const stateDir = join(bin, "state");
  const deps: CheckDependencies = {
    config: { tirionProvider: "claude_code", tirionModel: "m", tirionUntil: "2999-01-01T00:00:00Z", budgetUsd: 5, maxCallUsd: 0.5, hours: 9 },
    stateDir, runDir: join(bin, "run"), env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
  };
  const request = { chronoDir: repo, item: "item-1", stage: "test", durableRunId: "run-1" };
  const call = async () => JSON.parse(await readFile(join(bin, "call.json"), "utf8")) as { args: string[]; diff: string };
  const called = async () => (await readdir(bin)).includes("call.json");
  return { repo, deps, request, stateDir, status, call, called };
}

describe("tirionReview", () => {
  it("reviews in mode ask with new files in the diff, and undoes git add -N", async () => {
    const t = await setup({ text: NONE });
    const before = await t.status();
    await expect(tirionReview(t.request, t.deps)).resolves.toEqual({ blocking: [], sessionId: "sess_r" });
    const { args, diff } = await t.call();
    expect(args.slice(0, 4)).toEqual(["--prompt", "/review", "--prompt", 'Reply with only JSON: {"blocking":[{"file":"","line":0,"message":""}]}. blocking lists real bugs only; empty if none.']);
    expect(args.slice(-2)).toEqual(["--mode", "ask"]);
    expect(diff).toBe("test/[new] a.test.ts\n");
    expect(await t.status()).toBe(before);
    expect(findTirionSession(t.stateDir, "run-1")).toBeUndefined();
  });

  it("returns blocking findings", async () => {
    const blocking = [{ file: "src/old.ts", line: 1, message: "off by one" }];
    const t = await setup({ text: JSON.stringify({ blocking }) });
    await expect(tirionReview(t.request, t.deps)).resolves.toMatchObject({ blocking });
  });

  it.each(["```json", "```"])("accepts an answer wrapped in one %s fence", async (fence) => {
    const t = await setup({ text: `${fence}\n${NONE}\n\`\`\`\n` });
    await expect(tirionReview(t.request, t.deps)).resolves.toMatchObject({ blocking: [] });
  });

  it.each([
    `Here it is:\n\`\`\`json\n${NONE}\n\`\`\``,
    "Looks good to me.", "", "null", "{}", '{"blocking":"none"}', '{"blocking":["a bug"]}', '{"blocking":[null]}',
  ])("throws on the answer %j and still undoes git add -N", async (text) => {
    const t = await setup({ text });
    const before = await t.status();
    await expect(tirionReview(t.request, t.deps)).rejects.toThrow("did not answer with the asked JSON");
    expect(await t.status()).toBe(before);
  });

  it("undoes git add -N when tirion fails", async () => {
    const t = await setup({ exit: 1 });
    const before = await t.status();
    await expect(tirionReview(t.request, t.deps)).rejects.toThrow("tirion failed");
    expect((await t.call()).diff).toBe("test/[new] a.test.ts\n");
    expect(await t.status()).toBe(before);
  });
});

describe("checkEdit", () => {
  const files = ["src/old.ts"];

  it("skips the review when sonarjs finds a new issue", async () => {
    const t = await setup({ text: NONE });
    await writeFile(join(t.repo, "src/old.ts"), PROBLEM);
    const result = await checkEdit({ ...t.request, files, before: [] }, t.deps);
    expect(result).toMatchObject({ ok: false, blocking: [] });
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.sessionId).toBeUndefined();
    expect(await t.called()).toBe(false);
  });

  it("reviews when the only issues are old, and is ok with no findings", async () => {
    const t = await setup({ text: NONE });
    await writeFile(join(t.repo, "src/old.ts"), PROBLEM);
    const before = await sonarjsCheck(t.repo, files);
    await expect(checkEdit({ ...t.request, files, before }, t.deps)).resolves.toEqual({ ok: true, issues: [], blocking: [], sessionId: "sess_r" });
  });

  it("is not ok with a blocking finding", async () => {
    const t = await setup({ text: '{"blocking":[{"file":"src/old.ts","line":1,"message":"bug"}]}' });
    await expect(checkEdit({ ...t.request, files, before: [] }, t.deps)).resolves.toMatchObject({ ok: false, issues: [], blocking: [{ message: "bug" }] });
  });
});
