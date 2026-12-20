import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appendTimelineEvent, runDirFor } from "./timeline.js";

export async function logRestart(runsDir: string, code: number, now: () => Date = () => new Date()): Promise<void> {
  const startedText = await readFile(resolve(runsDir, "state/start-time"), "utf8").catch(() => "");
  const started = startedText ? new Date(startedText) : now();
  await appendTimelineEvent(runDirFor(runsDir, started), {
    agent: "supervisor",
    step: "restart",
    note: `crew exited ${code}`,
  }, now);
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  await logRestart(resolve("runs"), Number(process.argv[2]));
}
