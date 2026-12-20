import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appendTimelineEvent, runDirFor } from "./timeline.js";

export async function logCrash(error: unknown, runsDir: string, now: () => Date = () => new Date(), step = "crashed"): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const startedText = await readFile(join(runsDir, "state/start-time"), "utf8").catch(() => "");
  const started = startedText ? new Date(startedText) : now();
  await appendTimelineEvent(runDirFor(runsDir, started), { agent: "crew", step, note: message }, now);
}
