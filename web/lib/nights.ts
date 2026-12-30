import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { FileResult, Night, NightEvent, Totals } from "./types.ts";

const RUNS = path.join(process.cwd(), "..", "runs");
const MAX_NOTE = 170;
/** The first two nights ran before a night's folder was named after its repo. */
const EARLY: Record<string, string> = { "2026-12-29": "wanasit/chrono", "2026-12-30": "jkbrzt/rrule" };

type Row = Record<string, unknown>;

/** Reads a number under its Python name or its name in the first, TypeScript version. */
function num(row: Row, ...names: string[]): number {
  for (const name of names) if (typeof row[name] === "number") return row[name];
  return 0;
}

function optional(row: Row, ...names: string[]): number | null {
  return names.some((name) => typeof row[name] === "number") ? num(row, ...names) : null;
}

export function parseResult(line: string): FileResult {
  const row = JSON.parse(line) as Row;
  if (typeof row.file !== "string") throw new Error(`a result without a file: ${line.slice(0, 80)}`);
  return {
    file: row.file,
    before: num(row, "coverage_before", "coverageBefore"),
    after: optional(row, "coverage_new", "newTestsCoverage"),
    tests: optional(row, "cases"),
    planted: num(row, "planted", "mutantsTotal"),
    caught: num(row, "planted_caught", "mutantsCaught"),
    mlPlanted: num(row, "ml_planted"),
    mlCaught: num(row, "ml_caught"),
    pastChecked: num(row, "past_checked", "pastBugsChecked"),
    pastCaught: num(row, "past_caught", "pastBugsCaught"),
    pastNotRun: num(row, "past_not_run", "pastBugsNotRun"),
    cost: num(row, "cost", "costUsd"),
    suspected: (row.suspected_bugs ?? row.suspectedBugs ?? []) as string[],
    problem: (row.problem ?? row.stoppedFor ?? null) as string | null,
  };
}

export function parseEvent(line: string): NightEvent | null {
  const [time = "", stage = "", , file = "-", ...rest] = line.split(" | ");
  const at = Date.parse(time);
  const note = rest.join(" | ").replace(/^(\S+ \| )*(?=\S)/, (columns) => (columns.includes("- | ") ? "" : columns));
  // Housekeeping lines, and two stages the first version never built.
  if (Number.isNaN(at) || !note || /^prepared |not built/.test(note)) return null;
  return {
    at,
    clock: time.slice(11, 19),
    stage: stage === "timeMachine" ? "time machine" : stage,
    file: file === "-" ? null : file,
    note: note.length > MAX_NOTE ? `${note.slice(0, MAX_NOTE)}…` : note,
  };
}

export function sum(files: FileResult[]): Totals {
  const add = (pick: (file: FileResult) => number) => files.reduce((total, file) => total + pick(file), 0);
  return {
    files: files.length,
    tested: files.filter((file) => file.tests !== null).length,
    tests: add((file) => file.tests ?? 0),
    planted: add((file) => file.planted),
    caught: add((file) => file.caught),
    mlPlanted: add((file) => file.mlPlanted),
    mlCaught: add((file) => file.mlCaught),
    pastChecked: add((file) => file.pastChecked),
    pastCaught: add((file) => file.pastCaught),
    pastNotRun: add((file) => file.pastNotRun),
    cost: add((file) => file.cost),
  };
}

function lines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

function readNight(id: string): Night {
  const files = lines(path.join(RUNS, id, "results.jsonl")).map(parseResult);
  // shortcut: an owner with a hyphen in its name splits wrongly, fix when such a repo is run
  const repo = EARLY[id] ?? id.replace(/^[\d-]+-/, "").replace("-", "/");
  const events = lines(path.join(RUNS, id, "timeline.log")).flatMap((line) => parseEvent(line) ?? []);
  const quoted = lines(path.join(RUNS, id, "morning-report.md")).filter((line) => line.startsWith("> "));
  return {
    id,
    started: events[0]?.clock.slice(0, 5) ?? "",
    date: id.slice(0, 10),
    repo,
    url: `https://github.com/${repo}`,
    kind: EARLY[id] ? "First version, on JavaScript" : "Python and ML",
    files,
    events,
    correction: quoted.map((line) => line.slice(2)).join(" ").replaceAll("`", "") || null,
    totals: sum(files),
  };
}

/** Every night with results, newest first. */
export function readNights(): Night[] {
  return readdirSync(RUNS)
    .filter((id) => existsSync(path.join(RUNS, id, "results.jsonl")))
    .sort()
    .reverse()
    .map(readNight);
}
