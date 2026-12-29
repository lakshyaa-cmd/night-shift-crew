/**
 * Builds the morning dashboard and spoken summary for a finished (or running) night, with no model:
 *   npm run dashboard                      # the newest run folder
 *   npm run dashboard -- runs/2026-12-29 --open
 * Writes dashboard.html and spoken-summary.txt in the run folder; on macOS also voice-summary.m4a (skip with --no-voice).
 */
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { childEnv } from "./crew/child-env.js";
import { macSay, writeDashboard } from "./work/dashboard.js";
import { readItemResults } from "./work/report.js";

/** The newest dated folder under `runsDir`, or undefined when there is none. */
export async function newestRunDir(runsDir: string): Promise<string | undefined> {
  const names = (await readdir(runsDir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
  return names.length ? join(runsDir, names[names.length - 1]) : undefined;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { "no-voice": { type: "boolean" }, open: { type: "boolean" } } });
  const runDir = positionals[0] ?? await newestRunDir("runs");
  if (!runDir) throw new Error("no run folder found under runs/; pass one, like runs/2026-12-29");
  const results = await readItemResults(runDir);
  const path = await writeDashboard(runDir, results, values["no-voice"] ? undefined : macSay);
  console.log(`dashboard: ${path} (${results.length} file${results.length === 1 ? "" : "s"})`);
  if (values.open && process.platform === "darwin") await promisify(execFile)("open", [resolve(path)], { env: childEnv("open") });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
