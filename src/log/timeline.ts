import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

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

export async function appendTimelineEvent(
  runDir: string,
  event: TimelineEvent,
  clock: () => Date = () => new Date(),
): Promise<void> {
  const time = clock().toISOString();
  const values = [
    time,
    event.agent,
    event.step,
    event.file,
    event.tirionSession,
    event.sha,
    event.sonarAnalysis,
    event.durationMs,
    event.note,
  ].map((value) => value == null ? "-" : String(value));
  const line = values.map((value) => value.replace(/[|\r\n]/g, " ")).join(" | ");
  const jsonl = JSON.stringify({
    time,
    agent: event.agent ?? "-",
    step: event.step ?? "-",
    file: event.file ?? "-",
    tirionSession: event.tirionSession ?? "-",
    sha: event.sha ?? "-",
    sonarAnalysis: event.sonarAnalysis ?? "-",
    durationMs: event.durationMs ?? "-",
    note: event.note ?? "-",
  });

  await mkdir(runDir, { recursive: true });
  await appendFile(join(runDir, "timeline.log"), `${line}\n`);
  await appendFile(join(runDir, "timeline.jsonl"), `${jsonl}\n`);
}
