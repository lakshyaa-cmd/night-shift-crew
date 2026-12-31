import { readFileSync } from "node:fs";
import path from "node:path";

/** One file, scored on bugs the model never saw. `after` has one score for each of the two runs of lessons. */
export type Scored = {
  repo: string;
  commit: string;
  file: string;
  planted: number;
  /** Null when the crew never got working tests for the file. */
  before: number | null;
  after: number[];
  mlPlanted: number;
  mlBefore: number | null;
  mlAfter: number[];
};
type Benchmark = { date: string; model: string; requests: number; files: Scored[] };

export const readBenchmark = (): Benchmark =>
  JSON.parse(readFileSync(path.join(process.cwd(), "..", "benchmark", "results.json"), "utf8")) as Benchmark;

export function score(files: Scored[]) {
  const tested = files.filter((file) => file.before !== null);
  const add = (pick: (file: Scored) => number) => tested.reduce((total, file) => total + pick(file), 0);
  const gain = (file: Scored) => file.after[0]! + file.after[1]! - 2 * file.before!;
  return {
    files: files.length,
    tested: tested.length,
    better: tested.filter((file) => gain(file) > 0).length,
    worse: tested.filter((file) => gain(file) < 0).length,
    planted: add((file) => file.planted),
    before: add((file) => file.before!),
    after: [0, 1].map((run) => add((file) => file.after[run]!)),
    mlPlanted: add((file) => file.mlPlanted),
    mlBefore: add((file) => file.mlBefore!),
    mlAfter: [0, 1].map((run) => add((file) => file.mlAfter[run]!)),
  };
}
