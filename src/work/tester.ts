import { readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, posix, relative } from "node:path";
import type { JestRun, RunJest } from "./jest.js";

/** Sends one prompt to the crew's model and returns its text answer. */
export type WriteText = (prompt: string) => Promise<string>;

export interface TesterReport {
  testFile: string;
  /** Tests that passed 3 runs in a row. */
  cases: number;
  /** Repair rounds used (0 = the first draft passed). */
  rounds: number;
  /** Tests that passed in some runs and failed in others, before repair. */
  flaky: string[];
  /** Behaviour the model thinks is wrong; left out of the tests, not locked in. */
  suspectedBugs: string[];
  /** Line coverage (%) of the source file from the new tests alone. */
  lineCoverage?: number;
}

const RUNS = 3;
const MAX_SOURCE_CHARS = 16_000;
const MAX_EXAMPLE_CHARS = 4_000;

/** test/night-shift/<path under src>.test.ts */
export function testFileFor(sourceFile: string): string {
  return posix.join("test/night-shift", sourceFile.replace(/^src\//, "").replace(/\.ts$/, ".test.ts"));
}

function importPath(fromFile: string, toFile: string): string {
  const path = relative(dirname(fromFile), toFile).split("\\").join("/").replace(/\.ts$/, "");
  return path.startsWith(".") ? path : `./${path}`;
}

/** The code of the first ```ts block, or the whole answer when there is none. */
export function extractCode(answer: string): string {
  // Plain string search, not a regex: a model's answer can be long, and a backtracking regex is slow on it.
  const open = answer.indexOf("```");
  const bodyStart = open < 0 ? -1 : answer.indexOf("\n", open);
  if (bodyStart < 0) return `${answer.trim()}\n`;
  const close = answer.indexOf("```", bodyStart);
  // A cut-off answer has no closing fence: keep what follows the opening one.
  return `${answer.slice(bodyStart + 1, close < 0 ? undefined : close).trim()}\n`;
}

export function suspectedBugs(code: string): string[] {
  return [...code.matchAll(/\/\/\s*SUSPECTED BUG:\s*(.+)/g)].map((match) => match[1]!.trim());
}

/** A test from the repo near the file, as a style example (same locale folder first). */
async function exampleTest(target: string, sourceFile: string): Promise<{ path: string; code: string } | undefined> {
  const locale = /^src\/locales\/([^/]+)\//.exec(sourceFile)?.[1];
  const dirs = locale ? [join("test", locale), "test"] : ["test"];
  for (const dir of dirs) {
    const entries = await readdir(join(target, dir)).catch(() => []);
    const file = entries.filter((entry) => entry.endsWith(".test.ts")).sort((a, b) => a.localeCompare(b))[0];
    if (file) return { path: posix.join(dir, file), code: (await readFile(join(target, dir, file), "utf8")).slice(0, MAX_EXAMPLE_CHARS) };
  }
  return undefined;
}

export async function firstPrompt(target: string, sourceFile: string, testFile: string): Promise<string> {
  const source = (await readFile(join(target, sourceFile), "utf8")).slice(0, MAX_SOURCE_CHARS);
  const example = await exampleTest(target, sourceFile);
  return [
    `Write a Jest test file (TypeScript, ts-jest) for ${sourceFile}. It will be saved as ${testFile}.`,
    `Import the module under test from "${importPath(testFile, sourceFile)}". The package entry point is "${importPath(testFile, "src/index.ts")}".`,
    "Rules:",
    "- Test real, observable behaviour of this file. Never mock the module under test.",
    "- Use fixed reference dates (new Date(2012, 7, 10, 12)), never the current time.",
    "- Cover as many branches of the file as you can, with one describe block per exported item.",
    "- If you believe the code is wrong somewhere, don't write a test that locks the wrong output in. Add a line `// SUSPECTED BUG: <one sentence>` at the top instead.",
    "- Answer with exactly one ```ts code block holding the whole file, and nothing else.",
    "",
    `Source of ${sourceFile}:`,
    "```ts", source, "```",
    ...(example ? ["", `An existing test in this repo, for style (${example.path}):`, "```ts", example.code, "```"] : []),
  ].join("\n");
}

export function repairPrompt(code: string, failures: string[], flaky: string[]): string {
  return [
    "Some of these tests failed. Return the whole test file again, corrected.",
    "- Fix a test only when the test itself was wrong (wrong import, wrong API use, wrong date arithmetic).",
    "- If the code's real output looks like a bug, delete that test and add `// SUSPECTED BUG: <one sentence>` at the top. Never change an expectation just to match the output.",
    "- Delete any test that is flaky. Keep every passing test as it is.",
    "- Answer with exactly one ```ts code block holding the whole file, and nothing else.",
    ...(flaky.length ? ["", `Flaky tests: ${flaky.join("; ")}`] : []),
    "", "Failures:", failures.join("\n---\n").slice(0, 8_000),
    "", "Current file:", "```ts", code, "```",
  ].join("\n");
}

/** Runs the file 3 times: every test must pass every time. */
async function stableRuns(target: string, testFile: string, runJest: RunJest): Promise<{ runs: JestRun[]; flaky: string[]; failing: string[] }> {
  const runs: JestRun[] = [];
  for (let run = 0; run < RUNS; run += 1) runs.push(await runJest(target, [testFile]));
  const failedSomewhere = new Set(runs.flatMap((run) => run.failedTitles));
  const failedEverywhere = [...failedSomewhere].filter((title) => runs.every((run) => run.failedTitles.includes(title)));
  return { runs, flaky: [...failedSomewhere].filter((title) => !failedEverywhere.includes(title)), failing: failedEverywhere };
}

function failureSummary(broken: JestRun | undefined, failing: readonly string[], flaky: readonly string[]): string {
  if (broken?.timedOut) return "a test hung";
  if (broken) return "suite does not compile";
  return `${failing.length} failing, ${flaky.length} flaky`;
}

/**
 * Has the model write tests for one source file, keeps them only if they pass 3 runs in a row,
 * and sends failures back for repair at most `maxRepairs` times. Writes only the new test file.
 */
export async function writeTests(target: string, sourceFile: string, write: WriteText, runJest: RunJest, maxRepairs = 2): Promise<TesterReport> {
  const testFile = testFileFor(sourceFile);
  const path = join(target, testFile);
  await mkdir(dirname(path), { recursive: true });
  try {
    return await writeUntilStable(target, sourceFile, testFile, write, runJest, maxRepairs);
  } catch (error) {
    // Whatever stopped the loop (failing tests, a model error, the budget), no test file is left behind in the target.
    await rm(path, { force: true });
    throw error;
  }
}

async function writeUntilStable(target: string, sourceFile: string, testFile: string, write: WriteText, runJest: RunJest, maxRepairs: number): Promise<TesterReport> {
  const path = join(target, testFile);
  let code = extractCode(await write(await firstPrompt(target, sourceFile, testFile)));
  const flakyAll = new Set<string>();
  for (let round = 0; ; round += 1) {
    await writeFile(path, code);
    const { runs, flaky, failing } = await stableRuns(target, testFile, runJest);
    flaky.forEach((title) => flakyAll.add(title));
    const broken = runs.find((run) => !run.ran);
    if (!broken && !flaky.length && !failing.length && runs[0]!.passed > 0) {
      const coverage = await runJest(target, [testFile], { coverageFor: sourceFile });
      return { testFile, cases: runs[0]!.passed, rounds: round, flaky: [...flakyAll], suspectedBugs: suspectedBugs(code), lineCoverage: coverage.lineCoverage };
    }
    if (round >= maxRepairs) throw new Error(`tests for ${sourceFile} still fail after ${maxRepairs} repairs: ${failureSummary(broken, failing, flaky)}`);
    const failures = broken ? broken.failureMessages : runs.flatMap((run) => run.failureMessages);
    code = extractCode(await write(repairPrompt(code, [...new Set(failures)], flaky)));
  }
}
