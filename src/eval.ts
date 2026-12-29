/**
 * Scores any set of test files against one source file, with no model:
 *   npm run eval -- --file src/locales/it/parsers/ITRelativeDateFormatParser.ts --tests test/it/it_relative.test.ts
 * Prints line coverage, mutation score and past bugs caught. Used to measure the crew's tests against the repo's own.
 */
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { loadConfig } from "./config.js";
import { childEnv } from "./crew/child-env.js";
import { runJest, type RunJest } from "./work/jest.js";
import { runSabotage } from "./work/sabotage.js";
import { runTimeMachine } from "./work/time-machine.js";

export interface EvalResult {
  file: string;
  tests: string[];
  passed: number;
  failed: number;
  lineCoverage?: number;
  mutation: { caught: number; total: number; invalid: number; score?: number };
  pastBugs: { checked: number; caught: number; note?: string };
}

export async function evaluate(target: string, file: string, tests: string[], mutants: number, bugLimit: number, jest: RunJest = runJest): Promise<EvalResult> {
  const run = await jest(target, tests, { coverageFor: file });
  if (!run.ran || run.failed) throw new Error(`the tests must pass before they can be scored (${run.failed} failing)\n${run.failureMessages.join("\n")}`);
  // The planted bugs go into the target's own file. If git saw it unchanged before, it must be unchanged after.
  const gitDiff = () => promisify(execFile)("git", ["diff", "--quiet", "--", file], { cwd: target, env: childEnv("git") });
  const cleanBefore = await gitDiff().then(() => true, () => false);
  const sabotage = await runSabotage(target, file, tests, mutants, jest, cleanBefore ? async () => { await gitDiff(); } : undefined);
  const past = await runTimeMachine(target, file, tests, jest, bugLimit);
  return {
    file, tests, passed: run.passed, failed: run.failed, lineCoverage: run.lineCoverage,
    mutation: { caught: sabotage.caught, total: sabotage.total, invalid: sabotage.invalid, score: sabotage.score },
    pastBugs: { checked: past.checked, caught: past.caught, note: past.note },
  };
}

const pct = (value: number | undefined) => value === undefined ? "n/a" : `${Math.round(value * 100)}%`;
const coverageText = (value: number | undefined) => value === undefined ? "n/a" : `${value}%`;
const pastText = ({ caught, checked, note }: EvalResult["pastBugs"]) => note ? `${caught}/${checked} (${note})` : `${caught}/${checked}`;

export function formatEval(result: EvalResult): string {
  return [
    `file: ${result.file}`,
    `tests: ${result.tests.join(", ")} (${result.passed} passing)`,
    `line coverage from these tests: ${coverageText(result.lineCoverage)}`,
    `mutation score: ${pct(result.mutation.score)} (${result.mutation.caught}/${result.mutation.total} caught, ${result.mutation.invalid} did not compile)`,
    `past bugs caught: ${pastText(result.pastBugs)}`,
  ].join("\n");
}

const USAGE = "usage: npm run eval -- --file <source file> --tests <test file> [--tests …] [--target ../chrono] [--mutants 20] [--bugs 5] [--json]";

/** The command line: the text to print and the exit code. */
export async function cli(args: string[], jest: RunJest = runJest): Promise<{ code: number; output: string }> {
  const { values } = parseArgs({ args, options: {
    file: { type: "string" }, tests: { type: "string", multiple: true }, target: { type: "string" },
    mutants: { type: "string", default: "20" }, bugs: { type: "string", default: "5" }, json: { type: "boolean", default: false },
  } });
  const mutants = Number(values.mutants);
  const bugs = Number(values.bugs);
  const counts = Number.isInteger(mutants) && mutants >= 0 && Number.isInteger(bugs) && bugs >= 0;
  if (!values.file || !values.tests?.length || !counts) return { code: 2, output: USAGE };
  const target = resolve(values.target ?? loadConfig().targetRepoPath);
  const result = await evaluate(target, values.file, values.tests, mutants, bugs, jest);
  return { code: 0, output: values.json ? JSON.stringify(result, null, 2) : formatEval(result) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, output } = await cli(process.argv.slice(2));
  (code ? console.error : console.log)(output);
  process.exitCode = code;
}
