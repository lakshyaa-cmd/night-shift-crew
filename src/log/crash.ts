import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appendTimelineEvent, currentRunDir } from "./timeline.js";

export async function logCrash(error: unknown, runsDir: string, now: () => Date = () => new Date(), step = "crashed", runId?: string): Promise<void> {
  if (runId) {
    const stateDir = join(runsDir, "state");
    // The second line identifies this crash, so a restart counts it only once.
    await writeFile(join(stateDir, "last-crash"), `${runId}\n${randomUUID()}`).catch((writeError) => {
      console.error(`Could not record crashed run: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  await appendTimelineEvent(await currentRunDir(runsDir, now), { agent: "crew", step, note: message }, now);
}
