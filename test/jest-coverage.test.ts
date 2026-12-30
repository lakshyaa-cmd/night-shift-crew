import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jestFileMeasures, measuresFromSummary, type CoverageSummary } from "../src/work/jest-coverage.js";
import { rankCandidates } from "../src/work/scout.js";

const tempDirs: string[] = [];
afterEach(async () => { await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

const target = "/repo";
const summary: CoverageSummary = {
  total: { lines: { total: 30, covered: 20, pct: 66.66 } },
  "/repo/src/b.ts": { lines: { total: 20, covered: 10, pct: 50 } },
  "/repo/src/a.ts": { lines: { total: 10, covered: 10, pct: 100 } },
  "/repo/src/empty.ts": { lines: { total: 0, covered: 0, pct: "Unknown" } },
  "/elsewhere/x.ts": { lines: { total: 5, covered: 0, pct: 0 } },
};

describe("local Jest coverage for the Scout", () => {
  it("turns a json-summary into per-file measures relative to the target", () => {
    expect(measuresFromSummary(summary, target)).toEqual([
      { path: "src/a.ts", coverage: 100, uncoveredLines: 0, linesToCover: 10 },
      { path: "src/b.ts", coverage: 50, uncoveredLines: 10, linesToCover: 20 },
      { path: "src/empty.ts", coverage: 0, uncoveredLines: 0, linesToCover: 0 },
    ]);
    expect(rankCandidates(measuresFromSummary(summary, target)).map((file) => file.path)).toEqual(["src/b.ts"]);
  });

  it("runs the suite once and reuses the cached result", async () => {
    const dir = await mkdtemp(join(tmpdir(), "night-shift-coverage-test-"));
    tempDirs.push(dir);
    const cache = join(dir, "state", "coverage.json");
    let runs = 0;
    const run = async (_target: string, out: string) => { runs += 1; await writeFile(join(out, "coverage-summary.json"), JSON.stringify(summary)); };
    const first = await jestFileMeasures(target, cache, run);
    const second = await jestFileMeasures(target, cache, run);
    expect(runs).toBe(1);
    expect(second).toEqual(first);
    expect(JSON.parse(await readFile(cache, "utf8"))).toEqual(first);
  });

  it("fails clearly when Jest writes no summary", async () => {
    const dir = await mkdtemp(join(tmpdir(), "night-shift-coverage-test-"));
    tempDirs.push(dir);
    await expect(jestFileMeasures(target, join(dir, "coverage.json"), async () => {})).rejects.toThrow("no coverage summary");
  });
});
