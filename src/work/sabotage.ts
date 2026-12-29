import { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyMutant, findMutants, pickMutants } from "./mutants.js";
import type { JestRun, RunJest } from "./jest.js";

export type MutantOutcome = "caught" | "timed out" | "survived" | "invalid";
export interface MutantResult { line: number; description: string; outcome: MutantOutcome }
export interface SabotageReport {
  /** Mutants that compiled and ran. */
  total: number;
  /** Mutants the tests failed on, or hung on (counted as caught, as mutation testing tools do). */
  caught: number;
  /** Mutants that broke compilation: not counted either way. */
  invalid: number;
  /** caught / total, 0-1; undefined when no mutant ran. */
  score?: number;
  mutants: MutantResult[];
  /** Tests that failed on at least one mutant (they catch something). */
  usefulTests: string[];
}

/** How long one run against a planted bug may take before it counts as hung. */
export const MUTANT_TIMEOUT_MS = 120_000;

function outcomeOf(run: JestRun): MutantOutcome {
  if (run.timedOut) return "timed out";
  if (!run.ran) return "invalid";
  return run.failed > 0 ? "caught" : "survived";
}

/** While a bug is planted, Ctrl-C or a kill signal first writes the original file back, then exits. */
function restoreOnSignal(path: string, original: string): () => void {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const handler = (signal: NodeJS.Signals) => {
    writeFileSync(path, original);
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  for (const signal of signals) process.once(signal, handler);
  return () => { for (const signal of signals) process.off(signal, handler); };
}

/**
 * Plants `count` small bugs in `sourceFile`, one at a time, and runs `testPaths` against each.
 * A mutant is caught if the tests ran and an assertion failed, or if they hung. The original bytes are always put back,
 * also on Ctrl-C.
 */
export async function runSabotage(target: string, sourceFile: string, testPaths: string[], count: number, runJest: RunJest, verifyRestored?: () => Promise<void>): Promise<SabotageReport> {
  const path = join(target, sourceFile);
  const original = await readFile(path, "utf8");
  const chosen = pickMutants(findMutants(original, sourceFile), count);
  const mutants: MutantResult[] = [];
  const useful = new Set<string>();
  const stopGuard = restoreOnSignal(path, original);
  try {
    for (const mutant of chosen) {
      await writeFile(path, applyMutant(original, mutant));
      const run = await runJest(target, testPaths, { timeoutMs: MUTANT_TIMEOUT_MS });
      for (const title of run.failedTitles) useful.add(title);
      mutants.push({ line: mutant.line, description: mutant.description, outcome: outcomeOf(run) });
    }
  } finally {
    await writeFile(path, original);
    stopGuard();
  }
  await verifyRestored?.();
  const total = mutants.filter((mutant) => mutant.outcome !== "invalid").length;
  const caught = mutants.filter((mutant) => mutant.outcome === "caught" || mutant.outcome === "timed out").length;
  return { total, caught, invalid: mutants.length - total, score: total ? caught / total : undefined, mutants, usefulTests: [...useful] };
}
