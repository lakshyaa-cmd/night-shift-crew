import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { childEnv } from "../crew/child-env.js";
import type { FileMeasures } from "../sonar/client.js";

/** Jest's json-summary: one entry per file (absolute path), plus "total". */
export type CoverageSummary = Record<string, { lines: { total: number; covered: number; pct: number | "Unknown" } }>;

/** Per-file line coverage, in the same shape the Sonar client returns, with paths relative to the target. */
export function measuresFromSummary(summary: CoverageSummary, target: string): FileMeasures[] {
  return Object.entries(summary)
    .filter(([file]) => file !== "total")
    .map(([file, { lines }]) => {
      const path = (isAbsolute(file) ? relative(target, file) : file).split(sep).join("/");
      const coverage = typeof lines.pct === "number" ? lines.pct : 0;
      return { path, coverage, uncoveredLines: lines.total - lines.covered, linesToCover: lines.total };
    })
    .filter((file) => !file.path.startsWith(".."))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export type RunCoverage = (target: string, outDir: string) => Promise<void>;

/** The target's whole Jest suite, once, with a json-summary coverage report written to `outDir`. */
const runCoverage: RunCoverage = (target, outDir) => new Promise((resolve, reject) => {
  const args = [join(target, "node_modules", "jest", "bin", "jest.js"), "--ci", "--silent", "--coverage", "--coverageReporters=json-summary", `--coverageDirectory=${outDir}`];
  // Jest exits 1 when a test fails; coverage is still written, so only a missing report counts as failure.
  execFile(process.execPath, args, { cwd: target, env: { ...childEnv("jest"), CI: "1" }, timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 }, (error) => {
    if (error?.killed) reject(new Error("jest coverage run timed out"));
    else resolve();
  });
});

/**
 * File coverage from one local Jest run, for a target with no SonarQube Cloud project. The result is kept in
 * `cachePath`, so the night runs the full suite once and every later item reuses it.
 */
export async function jestFileMeasures(target: string, cachePath: string, run: RunCoverage = runCoverage): Promise<FileMeasures[]> {
  const cached = await readFile(cachePath, "utf8").catch(() => "");
  if (cached) return JSON.parse(cached) as FileMeasures[];
  const out = await mkdtemp(join(tmpdir(), "night-shift-coverage-"));
  try {
    await run(target, out);
    const text = await readFile(join(out, "coverage-summary.json"), "utf8").catch(() => "");
    if (!text) throw new Error("jest wrote no coverage summary; does the target's test suite run?");
    const measures = measuresFromSummary(JSON.parse(text) as CoverageSummary, target);
    await mkdir(dirname(cachePath), { recursive: true });
    await writeFile(cachePath, JSON.stringify(measures, null, 2));
    return measures;
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}
