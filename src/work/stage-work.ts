import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import type { NightshiftConfig } from "../config.js";
import { childEnv } from "../crew/child-env.js";
import { commitStage } from "../crew/git.js";
import { stageSpentUsd } from "../crew/budget.js";
import { STAGES, type Stage } from "../crew/stage-names.js";
import type { Handoff, StageResult, StageWork } from "../crew/stages.js";
import { createSonarClient, sonarProjectKey, type FileMeasures } from "../sonar/client.js";

import { runJest as defaultRunJest, type RunJest } from "./jest.js";
import { jestFileMeasures } from "./jest-coverage.js";
import { writeReport, type ItemResult } from "./report.js";
import { runSabotage, type SabotageReport } from "./sabotage.js";
import { pickFile } from "./scout.js";
import { writeTests, type TesterReport, type WriteText } from "./tester.js";
import { runTimeMachine, type TimeMachineReport } from "./time-machine.js";

const execFileAsync = promisify(execFile);

export interface WorkContext {
  config: NightshiftConfig;
  /** Absolute path of the target repo. */
  target: string;
  stateDir: string;
  runDir: string;
  write: WriteText;
  /** The item's public id, for commit trailers. */
  publicId: (item: string) => string;
  fileMeasures?: () => Promise<FileMeasures[]>;
  runJest?: RunJest;
  /** Past bug fixes replayed per file. */
  pastBugLimit?: number;
}

type ScoutOutput = { file: string; coverage: number; uncoveredLines: number; note: string };
type TestOutput = TesterReport & { tests: string; note: string; sha?: string };
type SabotageOutput = SabotageReport & { note: string };
type TimeMachineOutput = TimeMachineReport & { bugsCaught: number; note: string };

function output<T>(handoff: Handoff, stage: Stage): T | undefined {
  const found = handoff.previous.find((entry) => entry.stage === stage)?.output;
  return found && typeof found === "object" && !("status" in found) ? found as T : undefined;
}

const compileNote = (invalid: number) => (invalid ? ` (${invalid} did not compile)` : "");

/** Why the item's numbers are missing, for the report's "What went wrong" list. */
function stoppedFor(handoff: Handoff): Pick<ItemResult, "stoppedFor"> {
  if (handoff.stopped) return { stoppedFor: "stopped: budget" };
  if (handoff.failed) return { stoppedFor: `gave up at ${handoff.failed.stage}: ${handoff.failed.error}` };
  return {};
}

function needTests(handoff: Handoff, stage: Stage): TestOutput {
  const tests = output<TestOutput>(handoff, "test");
  if (!tests) throw new Error(`${stage} needs the test stage's result`);
  return tests;
}

/** The stages that do real work: Scout, Tester, Saboteur, Time Machine and Reporter. Fixer and Gatekeeper are not built. */
export function buildStageWork(ctx: WorkContext): Partial<Record<Stage, StageWork>> {
  const runJest = ctx.runJest ?? defaultRunJest;
  const fileMeasures = ctx.fileMeasures ?? (ctx.config.coverageSource === "jest"
    ? () => jestFileMeasures(ctx.target, join(ctx.stateDir, "coverage.json"))
    : () => createSonarClient().getFileMeasures(sonarProjectKey(ctx.config.targetRepoSlug)));
  return {
    scout: async (handoff): Promise<StageResult> => {
      const file = await pickFile(join(ctx.stateDir, "scouted.json"), handoff.item, await fileMeasures());
      if (!file) return { status: "no more files" };
      const result: ScoutOutput = { file: file.path, coverage: file.coverage, uncoveredLines: file.uncoveredLines, note: `${file.path}: ${file.coverage}% covered, ${file.uncoveredLines} lines uncovered` };
      return result as unknown as StageResult;
    },
    test: async (handoff) => {
      const report = await writeTests(ctx.target, handoff.file, ctx.write, runJest);
      const { stdout } = await execFileAsync("git", ["status", "--porcelain", "--", "src"], { cwd: ctx.target, env: childEnv("git") });
      if (stdout.trim()) throw new Error(`the Tester must not change source files: ${stdout.trim()}`);
      const sha = await commitStage(ctx.target, ctx.publicId(handoff.item), `test: night shift tests for ${handoff.file}`);
      const result: TestOutput = { ...report, tests: report.testFile, sha, note: `${report.cases} tests kept, ${report.lineCoverage ?? "?"}% of lines covered by them, ${report.rounds} repair round(s)` };
      return result as unknown as StageResult;
    },
    sabotage: async (handoff) => {
      const { testFile } = needTests(handoff, "sabotage");
      const verify = async () => { await execFileAsync("git", ["diff", "--exit-code", "--", handoff.file], { cwd: ctx.target, env: childEnv("git") }); };
      const report = await runSabotage(ctx.target, handoff.file, [testFile], ctx.config.sabotageMutants, runJest, verify);
      const result: SabotageOutput = { ...report, note: `caught ${report.caught} of ${report.total} planted bugs${compileNote(report.invalid)}` };
      return result as unknown as StageResult;
    },
    timeMachine: async (handoff) => {
      const { testFile } = needTests(handoff, "timeMachine");
      const report = await runTimeMachine(ctx.target, handoff.file, [testFile], runJest, ctx.pastBugLimit ?? 5);
      const result: TimeMachineOutput = { ...report, bugsCaught: report.caught, note: report.note ?? `would have caught ${report.caught} of ${report.checked} past bug fixes` };
      return result as unknown as StageResult;
    },
    report: async (handoff) => {
      const scout = output<ScoutOutput>(handoff, "scout");
      const tests = output<TestOutput>(handoff, "test");
      const sabotage = output<SabotageOutput>(handoff, "sabotage");
      const past = output<TimeMachineOutput>(handoff, "timeMachine");
      let costUsd = 0;
      for (const stage of STAGES) costUsd += await stageSpentUsd(ctx.stateDir, handoff.item, stage);
      const result: ItemResult = {
        item: handoff.item, file: handoff.file, coverageBefore: scout?.coverage, newTestsCoverage: tests?.lineCoverage,
        cases: tests?.cases, repairRounds: tests?.rounds, flaky: tests?.flaky.length, suspectedBugs: tests?.suspectedBugs,
        mutantsCaught: sabotage?.caught, mutantsTotal: sabotage?.total, pastBugsCaught: past?.caught, pastBugsChecked: past?.checked,
        costUsd: Math.round(costUsd * 10_000) / 10_000, ...stoppedFor(handoff),
      };
      const path = await writeReport(ctx.runDir, result);
      return { report: path, note: `report updated: ${path}` };
    },
  };
}
