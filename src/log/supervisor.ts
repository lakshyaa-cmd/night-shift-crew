import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appendTimelineEvent, currentRunDir } from "./timeline.js";

export async function logRestart(runsDir: string, code: number, now: () => Date = () => new Date()): Promise<void> {
  await appendTimelineEvent(await currentRunDir(runsDir, now), {
    agent: "supervisor",
    step: "restart",
    note: `crew exited ${code}`,
  }, now);
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  await logRestart(resolve("runs"), Number(process.argv[2]));
}
