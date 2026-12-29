import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnv } from "../crew/child-env.js";

/** One Jest run of some test files in the target repo. */
export interface JestRun {
  /** False when a suite did not compile or crashed before any test ran. */
  ran: boolean;
  passed: number;
  failed: number;
  /** Full titles of the failing tests. */
  failedTitles: string[];
  /** First lines of each failure, for a repair prompt. */
  failureMessages: string[];
  /** Line coverage (%) of `coverageFor`, when asked. */
  lineCoverage?: number;
  /** Jest was stopped at `timeoutMs`: a test hung (with a planted bug, usually an endless loop). */
  timedOut?: boolean;
}

export type RunJest = (target: string, testPaths: string[], options?: { coverageFor?: string; timeoutMs?: number }) => Promise<JestRun>;

interface JestJson {
  numPassedTests: number;
  numFailedTests: number;
  testResults: { status: string; message: string; assertionResults: { status: string; fullName: string; failureMessages: string[] }[] }[];
}

/** Reads Jest's --json output; a suite with a message but no tests did not compile or crashed. */
export function parseJestJson(json: JestJson): Omit<JestRun, "lineCoverage"> {
  const ran = json.testResults.length > 0 && json.testResults.every((suite) => suite.assertionResults.length > 0 || !suite.message);
  const failing = json.testResults.flatMap((suite) => suite.assertionResults.filter((test) => test.status === "failed"));
  const suiteErrors = json.testResults.filter((suite) => suite.assertionResults.length === 0 && suite.message).map((suite) => suite.message);
  return {
    ran,
    passed: json.numPassedTests,
    failed: json.numFailedTests,
    failedTitles: failing.map((test) => test.fullName),
    failureMessages: [...suiteErrors, ...failing.flatMap((test) => test.failureMessages)].map((message) => message.split("\n").slice(0, 8).join("\n")),
  };
}

/** Runs the given test files only (`--runTestsByPath`), never the whole suite. */
export const runJest: RunJest = async (target, testPaths, options = {}) => {
  const out = await mkdtemp(join(tmpdir(), "night-shift-jest-"));
  try {
    // Jest's own script from the target's node_modules, run by this Node: no command looked up on PATH.
    const args = [join(target, "node_modules", "jest", "bin", "jest.js"), "--ci", "--runTestsByPath", ...testPaths, "--json", `--outputFile=${join(out, "result.json")}`];
    if (options.coverageFor) {
      args.push("--coverage", `--collectCoverageFrom=${options.coverageFor}`, "--coverageReporters=json-summary", `--coverageDirectory=${join(out, "coverage")}`);
    }
    // Jest exits 1 when a test fails; the JSON file is the answer either way.
    const timedOut = await new Promise<boolean>((resolve) => {
      execFile(process.execPath, args, { cwd: target, env: { ...childEnv("jest"), CI: "1" }, timeout: options.timeoutMs ?? 300_000, maxBuffer: 64 * 1024 * 1024 }, (error) => resolve(!!error?.killed));
    });
    if (timedOut) return { ran: false, passed: 0, failed: 0, failedTitles: [], failureMessages: ["jest timed out: a test hung"], timedOut: true };
    const text = await readFile(join(out, "result.json"), "utf8").catch(() => "");
    let json: JestJson;
    try { json = JSON.parse(text) as JestJson; }
    catch { return { ran: false, passed: 0, failed: 0, failedTitles: [], failureMessages: ["jest wrote no result (it crashed)"] }; }
    const result: JestRun = parseJestJson(json);
    if (options.coverageFor) {
      const summary = await readFile(join(out, "coverage", "coverage-summary.json"), "utf8").catch(() => "");
      if (summary) result.lineCoverage = (JSON.parse(summary) as { total: { lines: { pct: number } } }).total.lines.pct;
    }
    return result;
  } finally {
    await rm(out, { recursive: true, force: true });
  }
};
