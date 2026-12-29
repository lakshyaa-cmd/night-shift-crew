import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cli, evaluate, formatEval } from "../src/eval.js";
import { runJest, type JestRun, type RunJest } from "../src/work/jest.js";
import { cleanup, execFile, tempDir } from "./crew-helpers.js";

afterEach(cleanup);

/** A stand-in for jest/bin/jest.js: writes the --json result (and a coverage summary when asked) that the test set up. */
const FAKE_JEST = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.writeFileSync(path.join(process.cwd(), "args.json"), JSON.stringify(args));
const mode = fs.readFileSync(path.join(process.cwd(), "mode"), "utf8").trim();
if (mode === "crash") process.exit(1);
const out = args.find((arg) => arg.startsWith("--outputFile=")).slice("--outputFile=".length);
const failed = mode === "fail";
fs.writeFileSync(out, JSON.stringify({
  numPassedTests: 1, numFailedTests: failed ? 1 : 0,
  testResults: [{ status: failed ? "failed" : "passed", message: "", assertionResults: [
    { status: "passed", fullName: "a works", failureMessages: [] },
    ...(failed ? [{ status: "failed", fullName: "b works", failureMessages: ["Expected 2"] }] : []),
  ] }],
}));
const coverageDir = args.find((arg) => arg.startsWith("--coverageDirectory="));
if (coverageDir) {
  const dir = coverageDir.slice("--coverageDirectory=".length);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "coverage-summary.json"), JSON.stringify({ total: { lines: { pct: 62.5 } } }));
}
process.exit(failed ? 1 : 0);
`;

async function fakeTarget(mode: "pass" | "fail" | "crash") {
  const target = await tempDir();
  await mkdir(join(target, "node_modules/jest/bin"), { recursive: true });
  await writeFile(join(target, "node_modules/jest/bin/jest.js"), FAKE_JEST);
  await writeFile(join(target, "mode"), mode);
  return target;
}

describe("runJest", () => {
  it("runs the target's own jest script on just the given files and reads its JSON and coverage", async () => {
    const target = await fakeTarget("pass");
    const result = await runJest(target, ["test/a.test.ts"], { coverageFor: "src/a.ts" });
    expect(result).toEqual({ ran: true, passed: 1, failed: 0, failedTitles: [], failureMessages: [], lineCoverage: 62.5 });
    const args = JSON.parse(await readFile(join(target, "args.json"), "utf8")) as string[];
    expect(args.slice(0, 3)).toEqual(["--ci", "--runTestsByPath", "test/a.test.ts"]);
    expect(args).toContain("--collectCoverageFrom=src/a.ts");
  });

  it("reads failures even though jest exits 1", async () => {
    const result = await runJest(await fakeTarget("fail"), ["test/a.test.ts"]);
    expect(result).toMatchObject({ ran: true, failed: 1, failedTitles: ["b works"], failureMessages: ["Expected 2"] });
    expect(result.lineCoverage).toBeUndefined();
  });

  it("reports a run that wrote no result as not run", async () => {
    expect(await runJest(await fakeTarget("crash"), ["test/a.test.ts"])).toMatchObject({ ran: false, failureMessages: ["jest wrote no result (it crashed)"] });
  });
});

it("stops a jest run that hangs and says so", async () => {
  const target = await fakeTarget("pass");
  await writeFile(join(target, "node_modules/jest/bin/jest.js"), "setTimeout(() => {}, 60_000);\n");
  expect(await runJest(target, ["test/a.test.ts"], { timeoutMs: 300 })).toMatchObject({ ran: false, timedOut: true, failureMessages: ["jest timed out: a test hung"] });
});

describe("eval", () => {
  const run = (overrides: Partial<JestRun> = {}): JestRun => ({ ran: true, passed: 3, failed: 0, failedTitles: [], failureMessages: [], ...overrides });

  async function repo() {
    const target = await tempDir();
    await execFile("git", ["init", "-b", "main", target]);
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src/a.ts"), "export const a = (x: number) => (x > 1 ? 2 : 3);\n");
    await execFile("git", ["-C", target, "add", "."]);
    await execFile("git", ["-C", target, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-m", "start"]);
    return target;
  }

  // Planted bugs that change the comparison are caught; the rest survive.
  const jest: RunJest = async (dir, _paths, options) => {
    if (options?.coverageFor) return run({ lineCoverage: 90 });
    const source = await readFile(join(dir, "src/a.ts"), "utf8");
    return source.includes("x > 1") ? run() : run({ failed: 1, failedTitles: ["a compares"] });
  };

  it("scores tests by coverage, planted bugs caught and past bugs caught", async () => {
    const result = await evaluate(await repo(), "src/a.ts", ["test/a.test.ts"], 10, 5, jest);
    expect(result).toMatchObject({ passed: 3, lineCoverage: 90, mutation: { caught: 2, total: 4, invalid: 0 }, pastBugs: { checked: 0, caught: 0 } });
    const text = formatEval(result);
    expect(text).toContain("line coverage from these tests: 90%");
    expect(text).toContain("mutation score: 50% (2/4 caught, 0 did not compile)");
    expect(text).toContain("past bugs caught: 0/0");
  });

  it("refuses to score tests that fail", async () => {
    await expect(evaluate(await repo(), "src/a.ts", ["t"], 5, 5, async () => run({ failed: 1, failureMessages: ["boom"] }))).rejects.toThrow("the tests must pass before they can be scored (1 failing)\nboom");
  });

  it("prints usage without a file, and JSON with --json", async () => {
    expect(await cli([])).toMatchObject({ code: 2, output: expect.stringContaining("usage: npm run eval") });
    const target = await repo();
    const { code, output } = await cli(["--target", target, "--file", "src/a.ts", "--tests", "test/a.test.ts", "--mutants", "2", "--json"], jest);
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ file: "src/a.ts", tests: ["test/a.test.ts"], mutation: { total: 2 } });
  });

  it("refuses counts that aren't whole numbers", async () => {
    expect(await cli(["--file", "f", "--tests", "t", "--mutants", "abc"])).toMatchObject({ code: 2 });
    expect(await cli(["--file", "f", "--tests", "t", "--bugs=-1"])).toMatchObject({ code: 2 });
  });

  it("notes a shallow target instead of replaying past bugs", () => {
    expect(formatEval({ file: "f", tests: ["t"], passed: 1, failed: 0, mutation: { caught: 0, total: 0, invalid: 0 }, pastBugs: { checked: 0, caught: 0, note: "shallow" } }))
      .toContain("line coverage from these tests: n/a\nmutation score: n/a (0/0 caught, 0 did not compile)\npast bugs caught: 0/0 (shallow)");
  });
});
