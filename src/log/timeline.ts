import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { redact } from "./redact.js";

export function runDirFor(runsDir: string, startDate: Date): string {
  const date = [startDate.getFullYear(), String(startDate.getMonth() + 1).padStart(2, "0"), String(startDate.getDate()).padStart(2, "0")].join("-");
  return join(runsDir, date);
}

/** The night's run folder; today's when the stored start time is missing or invalid. */
export async function currentRunDir(runsDir: string, now: () => Date): Promise<string> {
  const stored = new Date(await readFile(join(runsDir, "state/start-time"), "utf8").catch(() => ""));
  return runDirFor(runsDir, Number.isFinite(stored.getTime()) ? stored : now());
}

export interface TimelineEvent {
  agent?: string | number | null;
  step?: string | number | null;
  file?: string | number | null;
  tirionSession?: string | number | null;
  sha?: string | number | null;
  sonarAnalysis?: string | number | null;
  durationMs?: string | number | null;
  note?: string | number | null;
}

/** Local ISO time with the UTC offset: the same clock as the run folder's date. */
export function localIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const pad = (value: number) => String(Math.floor(value)).padStart(2, "0");
  const local = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return `${local}${offset < 0 ? "-" : "+"}${pad(Math.abs(offset) / 60)}:${pad(Math.abs(offset) % 60)}`;
}

export async function appendTimelineEvent(
  runDir: string,
  event: TimelineEvent,
  clock: () => Date = () => new Date(),
): Promise<void> {
  const values = [
    localIso(clock()),
    event.agent,
    event.step,
    event.file,
    event.tirionSession,
    event.sha,
    event.sonarAnalysis,
    event.durationMs,
    event.note,
  ].map((value) => value == null ? "-" : String(value));
  // Redacted before delimiters are replaced, so a secret containing one still matches.
  const line = values.map((value) => redact(value).replace(/[|\r\n]/g, " ")).join(" | ");

  await mkdir(runDir, { recursive: true });
  await appendFile(join(runDir, "timeline.log"), `${line}\n`);
}
