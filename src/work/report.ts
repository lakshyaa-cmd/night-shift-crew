import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeDashboard, type Speak } from "./dashboard.js";

/** One work item's numbers, as the report stage saw them. */
export interface ItemResult {
  item: string;
  file: string;
  /** Line coverage (%) before the night, from SonarQube. */
  coverageBefore?: number;
  /** Line coverage (%) from the new tests alone. */
  newTestsCoverage?: number;
  cases?: number;
  repairRounds?: number;
  flaky?: number;
  suspectedBugs?: string[];
  mutantsCaught?: number;
  mutantsTotal?: number;
  pastBugsCaught?: number;
  pastBugsChecked?: number;
  costUsd: number;
  stoppedFor?: string;
}

/** Saves the item's line in results.jsonl (replacing an earlier line for the same item) and returns every line. */
export async function saveItemResult(runDir: string, result: ItemResult): Promise<ItemResult[]> {
  const lines = (await readItemResults(runDir)).filter((line) => line.item !== result.item);
  const all = [...lines, result];
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "results.jsonl"), all.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return all;
}

/** Every item's line saved so far in results.jsonl; none when there is no file. */
export async function readItemResults(runDir: string): Promise<ItemResult[]> {
  return (await readFile(join(runDir, "results.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean)
    .map((line) => { try { return JSON.parse(line) as ItemResult; } catch { return undefined; } })
    .filter((line): line is ItemResult => !!line);
}

const sum = (results: readonly ItemResult[], key: keyof ItemResult) => results.reduce((total, result) => total + (typeof result[key] === "number" ? result[key] as number : 0), 0);
const percent = (part: number, whole: number) => whole ? `${Math.round((part / whole) * 100)}%` : "n/a";
const value = (number: number | undefined, suffix = "") => number === undefined ? "–" : `${number}${suffix}`;
const fileTag = (file: string) => file ? " `" + file + "`" : "";
const ratio = (part: number | undefined, whole: number | undefined) => whole ? `${part ?? 0}/${whole}` : "–";

/** The night in numbers: what went wrong first, then what it did. */
export function formatReport(results: readonly ItemResult[]): string {
  const tested = results.filter((result) => result.cases !== undefined);
  const caught = sum(results, "mutantsCaught");
  const total = sum(results, "mutantsTotal");
  const pastCaught = sum(results, "pastBugsCaught");
  const pastChecked = sum(results, "pastBugsChecked");
  const cost = sum(results, "costUsd");
  const problems = results.filter((result) => result.stoppedFor || result.cases === undefined);
  const suspected = results.flatMap((result) => (result.suspectedBugs ?? []).map((bug) => `- \`${result.file}\`: ${bug}`));
  return [
    "# Night Shift report", "",
    "## What went wrong",
    ...(problems.length ? problems.map((result) => `- ${result.item}${fileTag(result.file)}: ${result.stoppedFor ?? "no tests kept"}`) : ["- Nothing."]),
    "", "## Needs your attention",
    ...(suspected.length ? suspected : ["- No suspected bugs."]),
    "", "## Summary",
    `- Files with new tests: ${tested.length} of ${results.length}`,
    `- Tests kept (each passed 3 runs in a row): ${sum(results, "cases")}`,
    `- Planted bugs caught (mutation score): ${caught}/${total} (${percent(caught, total)})`,
    `- Real past bugs the tests would have caught: ${pastCaught}/${pastChecked}`,
    `- Flaky tests removed: ${sum(results, "flaky")}`,
    `- Model spend: $${cost.toFixed(2)} ($${tested.length ? (cost / tested.length).toFixed(2) : "0.00"} per tested file)`,
    "", "## Per file",
    "| File | Coverage before | New tests alone | Tests | Mutants caught | Past bugs | Cost |",
    "|---|---|---|---|---|---|---|",
    ...results.map((result) => `| \`${result.file}\` | ${value(result.coverageBefore, "%")} | ${value(result.newTestsCoverage, "%")} | ${value(result.cases)} | ${ratio(result.mutantsCaught, result.mutantsTotal)} | ${ratio(result.pastBugsCaught, result.pastBugsChecked)} | $${result.costUsd.toFixed(2)} |`),
    "",
  ].join("\n");
}

/**
 * Writes the morning report with no model, from results.jsonl and a line for each item that stopped
 * before the report stage could save one, then the dashboard; with `speak`, the spoken summary as audio too.
 * Nothing is added to results.jsonl.
 */
export async function writeNightReport(runDir: string, stopped: readonly ItemResult[], speak?: Speak): Promise<string> {
  const saved = await readItemResults(runDir);
  const missing = stopped.filter((result) => !saved.some((line) => line.item === result.item));
  const results = [...saved, ...missing];
  const path = join(runDir, "morning-report.md");
  await mkdir(runDir, { recursive: true });
  await writeFile(path, formatReport(results));
  await writeDashboard(runDir, results, speak);
  return path;
}

export async function writeReport(runDir: string, result: ItemResult): Promise<string> {
  const path = join(runDir, "morning-report.md");
  const results = await saveItemResult(runDir, result);
  await writeFile(path, formatReport(results));
  await writeDashboard(runDir, results);
  return path;
}
