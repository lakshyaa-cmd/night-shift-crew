import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseJestJson, type JestRun, type RunJest } from "../src/work/jest.js";
import { applyMutant, findMutants, pickMutants } from "../src/work/mutants.js";
import { formatReport, saveItemResult, writeNightReport, type ItemResult } from "../src/work/report.js";
import { shortError } from "../src/crew/stages.js";
import { MUTANT_TIMEOUT_MS, runSabotage } from "../src/work/sabotage.js";
import { pickFile, rankCandidates } from "../src/work/scout.js";
import { extractCode, suspectedBugs, testFileFor, writeTests } from "../src/work/tester.js";
import { bugFixCommits, runTimeMachine } from "../src/work/time-machine.js";
import { cleanup, execFile, tempDir } from "./crew-helpers.js";

afterEach(cleanup);

const run = (overrides: Partial<JestRun> = {}): JestRun => ({ ran: true, passed: 2, failed: 0, failedTitles: [], failureMessages: [], ...overrides });
const measure = (path: string, coverage: number, uncoveredLines: number, linesToCover = 10) => ({ path, coverage, uncoveredLines, linesToCover });

describe("parseJestJson", () => {
  it("counts passing and failing tests and keeps the failing titles", () => {
    const result = parseJestJson({
      numPassedTests: 1, numFailedTests: 1,
      testResults: [{ status: "failed", message: "", assertionResults: [
        { status: "passed", fullName: "a works", failureMessages: [] },
        { status: "failed", fullName: "b works", failureMessages: ["Expected 1\nReceived 2"] },
      ] }],
    });
    expect(result).toMatchObject({ ran: true, passed: 1, failed: 1, failedTitles: ["b works"], failureMessages: ["Expected 1\nReceived 2"] });
  });

  it("reports a suite that did not compile as not run", () => {
    const result = parseJestJson({ numPassedTests: 0, numFailedTests: 0, testResults: [{ status: "failed", message: "TS2307: Cannot find module", assertionResults: [] }] });
    expect(result.ran).toBe(false);
    expect(result.failureMessages).toEqual(["TS2307: Cannot find module"]);
  });
});

describe("mutants", () => {
  const source = [
    'import { thing } from "./thing";',
    "type Size = 1 | 2;",
    "export function check(a: number, b: number, label: string): string {",
    "  const config = { 7: true };",
    "  if (a < b && b === 3) return label + \"!\";",
    "  return String(a + 1);",
    "}",
  ].join("\n");

  it("finds operator swaps, number bumps, boolean flips and negated if conditions, but not types or imports", () => {
    const descriptions = findMutants(source).map((mutant) => mutant.description);
    expect(descriptions).toEqual(expect.arrayContaining(["< → <=", "&& → ||", "=== → !==", "3 → 4", "true → false", "negated if condition", "+ → -", "1 → 2"]));
    // The 1 and 2 in `type Size`, the property name 7 and the string + are left alone.
    expect(descriptions.filter((description) => description === "1 → 2")).toHaveLength(1);
    expect(descriptions).not.toContain("7 → 8");
    expect(findMutants(source).filter((mutant) => mutant.line === 5 && mutant.description === "+ → -")).toHaveLength(0);
  });

  it("applies one mutant at a time and spreads picks over the file", () => {
    const mutants = findMutants(source);
    const swap = mutants.find((mutant) => mutant.description === "< → <=")!;
    expect(applyMutant(source, swap)).toContain("if (a <= b && b === 3)");
    const picked = pickMutants(mutants, 3);
    expect(picked).toHaveLength(3);
    expect(picked[0]).toBe(mutants[0]);
    expect(picked[2]!.line).toBeGreaterThan(picked[0]!.line);
    expect(pickMutants(mutants.slice(0, 2), 5)).toHaveLength(2);
  });
});

describe("runSabotage", () => {
  it("scores caught and survived mutants, skips ones that don't compile, and always restores the file", async () => {
    const target = await tempDir();
    const original = "export const f = (a: number) => (a > 1 ? 2 : 3);\n";
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/f.ts"), original);
    let call = 0;
    const outcomes = [run({ failed: 1, failedTitles: ["f picks"] }), run(), run({ ran: false })];
    const fakeJest: RunJest = async () => outcomes[call++ % outcomes.length]!;
    let restored = "";
    const report = await runSabotage(target, "src/f.ts", ["test/f.test.ts"], 3, fakeJest, async () => { restored = await readFile(join(target, "src/f.ts"), "utf8"); });
    expect(report).toMatchObject({ total: 2, caught: 1, invalid: 1, score: 0.5, usefulTests: ["f picks"] });
    expect(report.mutants.map((mutant) => mutant.outcome)).toEqual(["caught", "survived", "invalid"]);
    expect(restored).toBe(original);
  });

  it("counts a planted bug the tests hang on as caught, with a time limit on each run", async () => {
    const target = await tempDir();
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/f.ts"), "export const x = 1 + 2;\n");
    const limits: (number | undefined)[] = [];
    const hung: RunJest = async (_dir, _paths, options) => { limits.push(options?.timeoutMs); return run({ ran: false, timedOut: true }); };
    const report = await runSabotage(target, "src/f.ts", ["t"], 1, hung);
    expect(report).toMatchObject({ total: 1, caught: 1, invalid: 0, score: 1, mutants: [{ outcome: "timed out" }] });
    expect(limits).toEqual([MUTANT_TIMEOUT_MS]);
  });

  it("puts the file back on Ctrl-C while a bug is planted, and stops listening once done", async () => {
    const target = await tempDir();
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/f.ts"), "export const x = 1 + 2;\n");
    const before = process.listenerCount("SIGINT");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    let planted = "";
    await runSabotage(target, "src/f.ts", ["t"], 1, async () => {
      planted = await readFile(join(target, "src/f.ts"), "utf8");
      process.emit("SIGINT", "SIGINT");
      return run();
    });
    expect(planted).not.toBe("export const x = 1 + 2;\n");
    expect(exit).toHaveBeenCalledWith(130);
    expect(await readFile(join(target, "src/f.ts"), "utf8")).toBe("export const x = 1 + 2;\n");
    expect(process.listenerCount("SIGINT")).toBe(before);
    exit.mockRestore();
  });

  it("restores the file even when a test run throws", async () => {
    const target = await tempDir();
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/f.ts"), "export const x = 1 + 2;\n");
    await expect(runSabotage(target, "src/f.ts", ["t"], 2, async () => { throw new Error("jest crashed"); })).rejects.toThrow("jest crashed");
    expect(await readFile(join(target, "src/f.ts"), "utf8")).toBe("export const x = 1 + 2;\n");
  });
});

describe("scout", () => {
  it("ranks source files by uncovered lines, then by coverage, and skips tests, declarations and covered files", () => {
    const ranked = rankCandidates([
      measure("src/a.ts", 50, 10), measure("src/b.ts", 20, 30), measure("src/c.ts", 10, 10),
      measure("src/types.d.ts", 0, 40), measure("test/a.test.ts", 0, 40), measure("src/done.ts", 100, 0), measure("src/empty.ts", 0, 0, 0),
    ]);
    expect(ranked.map((file) => file.path)).toEqual(["src/b.ts", "src/c.ts", "src/a.ts"]);
  });

  it("gives each item its own file, the same one again on a re-run, and nothing once all are taken", async () => {
    const path = join(await tempDir(), "state/scouted.json");
    const files = [measure("src/a.ts", 50, 10), measure("src/b.ts", 20, 30)];
    expect((await pickFile(path, "item-1", files))?.path).toBe("src/b.ts");
    expect((await pickFile(path, "item-2", files))?.path).toBe("src/a.ts");
    expect((await pickFile(path, "item-1", files))?.path).toBe("src/b.ts");
    expect(await pickFile(path, "item-3", files)).toBeUndefined();
  });
});

describe("report", () => {
  const result = (overrides: Partial<ItemResult>): ItemResult => ({ item: "item-1", file: "src/a.ts", costUsd: 0.1, ...overrides });

  it("replaces an item's earlier line instead of adding a second one", async () => {
    const runDir = await tempDir();
    await saveItemResult(runDir, result({ cases: 1 }));
    const all = await saveItemResult(runDir, result({ cases: 4 }));
    expect(all).toEqual([result({ cases: 4 })]);
  });

  it("puts problems and suspected bugs first, then the totals and a row per file", () => {
    const text = formatReport([
      result({ cases: 5, coverageBefore: 20, newTestsCoverage: 80, mutantsCaught: 3, mutantsTotal: 4, pastBugsCaught: 1, pastBugsChecked: 2, flaky: 1, suspectedBugs: ["returns null on Feb 30"] }),
      result({ item: "item-2", file: "src/b.ts", costUsd: 0.3, stoppedFor: "stopped: budget" }),
    ]);
    expect(text.indexOf("## What went wrong")).toBeLessThan(text.indexOf("## Summary"));
    expect(text).toContain("- item-2 `src/b.ts`: stopped: budget");
    expect(text).toContain("- `src/a.ts`: returns null on Feb 30");
    expect(text).toContain("- Planted bugs caught (mutation score): 3/4 (75%)");
    expect(text).toContain("- Real past bugs the tests would have caught: 1/2");
    expect(text).toContain("- Model spend: $0.40 ($0.40 per tested file)");
    expect(text).toContain("| `src/a.ts` | 20% | 80% | 5 | 3/4 | 1/2 | $0.10 |");
  });
});

describe("tester", () => {
  it("names the test file after the source file and reads the model's answer", () => {
    expect(testFileFor("src/locales/it/parsers/X.ts")).toBe("test/night-shift/locales/it/parsers/X.test.ts");
    expect(extractCode("Here you go:\n```ts\nconst a = 1;\n```\nDone.")).toBe("const a = 1;\n");
    expect(extractCode("const b = 2;")).toBe("const b = 2;\n");
    expect(suspectedBugs("// SUSPECTED BUG: drops the year\n// SUSPECTED BUG: off by one\ntest()")).toEqual(["drops the year", "off by one"]);
  });

  async function sourceRepo() {
    const target = await tempDir();
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/a.ts"), "export const a = () => 1;\n");
    return target;
  }

  it("keeps tests only after 3 clean runs, repairing failures in between", async () => {
    const target = await sourceRepo();
    const prompts: string[] = [];
    const write = async (prompt: string) => { prompts.push(prompt); return prompts.length === 1 ? "```ts\nfirst draft\n```" : "```ts\n// SUSPECTED BUG: a should be 2\nfixed draft\n```"; };
    const fakeJest: RunJest = async (dir, paths, options) => {
      const code = await readFile(join(dir, paths[0]!), "utf8");
      if (options?.coverageFor) return run({ lineCoverage: 100 });
      return code.includes("first") ? run({ passed: 1, failed: 1, failedTitles: ["a is 2"], failureMessages: ["expected 2, got 1"] }) : run({ passed: 3 });
    };
    const report = await writeTests(target, "src/a.ts", write, fakeJest);
    expect(report).toEqual({ testFile: "test/night-shift/a.test.ts", cases: 3, rounds: 1, flaky: [], suspectedBugs: ["a should be 2"], lineCoverage: 100 });
    expect(prompts[0]).toContain('Import the module under test from "../../src/a"');
    expect(prompts[1]).toContain("expected 2, got 1");
    expect(await readFile(join(target, report.testFile), "utf8")).toContain("fixed draft");
  });

  it("treats a test that fails only sometimes as flaky and gives up after the repair limit, leaving no file", async () => {
    const target = await sourceRepo();
    let runs = 0;
    const fakeJest: RunJest = async () => (runs++ % 3 === 1 ? run({ passed: 1, failed: 1, failedTitles: ["timing"] }) : run());
    await expect(writeTests(target, "src/a.ts", async () => "```ts\ndraft\n```", fakeJest, 1)).rejects.toThrow("0 failing, 1 flaky");
    await expect(readFile(join(target, "test/night-shift/a.test.ts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves no test file behind when the model call fails during a repair", async () => {
    const target = await sourceRepo();
    let calls = 0;
    const write = async () => { if (calls++ === 0) return "```ts\ndraft\n```"; throw new Error("stopped: budget"); };
    await expect(writeTests(target, "src/a.ts", write, async () => run({ failed: 1, failedTitles: ["a"] }))).rejects.toThrow("stopped: budget");
    await expect(readFile(join(target, "test/night-shift/a.test.ts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("says a test hung instead of calling the suite broken", async () => {
    const target = await sourceRepo();
    await expect(writeTests(target, "src/a.ts", async () => "```ts\ndraft\n```", async () => run({ ran: false, timedOut: true }), 0)).rejects.toThrow("still fail after 0 repairs: a test hung");
  });

  it("keeps a cut-off answer's code without its opening fence", () => {
    expect(extractCode("Here:\n```ts\ntest('a', () => {});\n")).toBe("test('a', () => {});\n");
  });
});

describe("time machine", () => {
  const commit = (target: string, message: string) => execFile("git", ["-C", target, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-am", message]);

  async function history() {
    const target = await tempDir();
    await execFile("git", ["init", "-b", "main", target]);
    await mkdir(join(target, "src"), { recursive: true });
    await mkdir(join(target, "node_modules"), { recursive: true });
    await writeFile(join(target, ".gitignore"), "node_modules\ntest/night-shift\n");
    await writeFile(join(target, "src/a.ts"), "export const a = 0;\n");
    await execFile("git", ["-C", target, "add", "."]);
    await commit(target, "start");
    await writeFile(join(target, "src/a.ts"), "export const a = 1;\n");
    await commit(target, "fix: a returns 1");
    await writeFile(join(target, "src/a.ts"), "export const a = 1; // tidy\n");
    await commit(target, "tidy comments");
    await mkdir(join(target, "test/night-shift"), { recursive: true });
    await writeFile(join(target, "test/night-shift/a.test.ts"), "expects 1\n");
    return target;
  }

  it("never replays a repo's first commit, which has nothing before it", async () => {
    const target = await tempDir();
    await execFile("git", ["init", "-b", "main", target]);
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/a.ts"), "export const a = 0;\n");
    await execFile("git", ["-C", target, "add", "."]);
    await commit(target, "fix: first version");
    await writeFile(join(target, "src/a.ts"), "export const a = 1;\n");
    await commit(target, "fix: a returns 1");
    expect((await bugFixCommits(target, "src/a.ts", 5)).map((entry) => entry.subject)).toEqual(["fix: a returns 1"]);
  });

  it("finds only bug-fix commits for the file", async () => {
    const target = await history();
    expect((await bugFixCommits(target, "src/a.ts", 5)).map((entry) => entry.subject)).toEqual(["fix: a returns 1"]);
  });

  it("counts a past bug as caught when a test fails before the fix and passes on it", async () => {
    const target = await history();
    const fakeJest: RunJest = async (tree, paths) => {
      const source = await readFile(join(tree, "src/a.ts"), "utf8");
      expect(await readFile(join(tree, paths[0]!), "utf8")).toBe("expects 1\n");
      return source.includes("= 0") ? run({ passed: 0, failed: 1, failedTitles: ["a is 1"] }) : run({ passed: 1 });
    };
    const report = await runTimeMachine(target, "src/a.ts", ["test/night-shift/a.test.ts"], fakeJest);
    expect(report).toMatchObject({ checked: 1, caught: 1, bugs: [{ subject: "fix: a returns 1", caught: true, tests: ["a is 1"] }] });
    const { stdout } = await execFile("git", ["-C", target, "worktree", "list"]);
    expect(stdout.trim().split("\n")).toHaveLength(1);
  });

  it("doesn't count a past bug when the tests don't compile before the fix", async () => {
    const target = await history();
    const report = await runTimeMachine(target, "src/a.ts", ["test/night-shift/a.test.ts"], async () => run({ ran: false }));
    expect(report).toMatchObject({ checked: 1, caught: 0, bugs: [{ caught: false, note: expect.stringContaining("can't tell") }] });
  });
});

describe("writeNightReport", () => {
  it("adds a line for each stopped item that results.jsonl lacks, without saving it", async () => {
    const dir = await tempDir();
    await saveItemResult(dir, { item: "item-1", file: "src/a.ts", cases: 3, costUsd: 0.1 });
    const path = await writeNightReport(dir, [
      { item: "item-1", file: "src/a.ts", costUsd: 0, stoppedFor: "stale" },
      { item: "item-2", file: "", costUsd: 0, stoppedFor: "gave up at scout: no file" },
    ]);
    const report = await readFile(path, "utf8");
    expect(report).toContain("- item-2: gave up at scout: no file");
    expect(report).not.toContain("stale");
    expect(report).toContain("- Files with new tests: 1 of 2");
    expect(await readFile(join(dir, "results.jsonl"), "utf8")).not.toContain("item-2");
  });
});

describe("shortError", () => {
  it("keeps the vendor's message and drops the JSON around it", () => {
    expect(shortError('Model provider g failed: 404 [{ "error": { "code": 404, "message": "This model is gone.", "status": "NOT_FOUND" } } ]')).toBe("Model provider g failed: 404 This model is gone.");
  });
  it("cuts a long error to one line of 300 characters", () => {
    const text = shortError(`a\n${"b".repeat(400)}`);
    expect(text).toHaveLength(300);
    expect(text.startsWith("a b")).toBe(true);
    expect(text.endsWith("...")).toBe(true);
  });
});
