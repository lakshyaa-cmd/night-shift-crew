import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyMutant, findMutants, pickMutants } from "./mutants.js";
import type { RunJest } from "./jest.js";

export interface MutantResult { line: number; description: string; outcome: "caught" | "survived" | "invalid" }
export interface SabotageReport {
  /** Mutants that compiled and ran. */
  total: number;
  caught: number;
  /** Mutants that broke compilation: not counted either way. */
  invalid: number;
  /** caught / total, 0-1; undefined when no mutant ran. */
  score?: number;
  mutants: MutantResult[];
  /** Tests that failed on at least one mutant (they catch something). */
  usefulTests: string[];
}

/**
 * Plants `count` small bugs in `sourceFile`, one at a time, and runs `testPaths` against each.
 * A mutant is caught only if the tests ran and an assertion failed. The original bytes are always put back.
 */
export async function runSabotage(target: string, sourceFile: string, testPaths: string[], count: number, runJest: RunJest, verifyRestored?: () => Promise<void>): Promise<SabotageReport> {
  const path = join(target, sourceFile);
  const original = await readFile(path, "utf8");
  const chosen = pickMutants(findMutants(original, sourceFile), count);
  const mutants: MutantResult[] = [];
  const useful = new Set<string>();
  try {
    for (const mutant of chosen) {
      await writeFile(path, applyMutant(original, mutant));
      const run = await runJest(target, testPaths);
      let outcome: "invalid" | "caught" | "survived" = "survived";
      if (!run.ran) outcome = "invalid";
      else if (run.failed > 0) outcome = "caught";
      for (const title of run.failedTitles) useful.add(title);
      mutants.push({ line: mutant.line, description: mutant.description, outcome });
    }
  } finally {
    await writeFile(path, original);
  }
  await verifyRestored?.();
  const total = mutants.filter((mutant) => mutant.outcome !== "invalid").length;
  const caught = mutants.filter((mutant) => mutant.outcome === "caught").length;
  return { total, caught, invalid: mutants.length - total, score: total ? caught / total : undefined, mutants, usefulTests: [...useful] };
}
