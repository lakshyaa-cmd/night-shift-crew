import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ConfigLoadError, loadConfig, validateSetup } from "./config.js";
export { ConfigLoadError } from "./config.js";
import { dryRun } from "./crew/receipt.js";
import { CrewAlreadyRunningError, currentRunId, runCrew } from "./crew/stages.js";
import { logCrash } from "./log/crash.js";
import { redactConsoleError } from "./log/redact.js";

export function isDryRun(args: string[] = process.argv.slice(2)): boolean {
  return args.includes("--dry-run");
}

export function isHandoverOnly(args: string[] = process.argv.slice(2)): boolean {
  return args.includes("--handover-only");
}

export function exitCodeFor(error: unknown): number {
  if (error instanceof CrewAlreadyRunningError) return 3;
  if (error instanceof ConfigLoadError) return 2;
  return 1;
}

export function envFilePath(cwd = process.cwd()): string | undefined {
  const localEnvPath = resolve(cwd, ".env");
  if (existsSync(localEnvPath)) return localEnvPath;
  const parentEnvPath = resolve(cwd, "../.env");
  return existsSync(parentEnvPath) ? parentEnvPath : undefined;
}

export async function main(args: string[]): Promise<number> {
  try {
    const envPath = envFilePath();
    if (envPath) {
      try { process.loadEnvFile(envPath); }
      catch (error) { throw new ConfigLoadError(`Could not load .env: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (isHandoverOnly(args)) return 0;
    if (isDryRun(args)) {
      await dryRun({ stateDir: resolve("runs/state") });
      return 0;
    }
    const config = loadConfig();
    validateSetup(config, resolve("runs/state/start-time"));
    await runCrew({ config, demo: args.includes("--demo"), realStages: true });
    return 0;
  } catch (error) {
    const refused = error instanceof CrewAlreadyRunningError;
    const runId = refused || error instanceof ConfigLoadError ? undefined : currentRunId();
    try {
      await logCrash(error, resolve("runs"), undefined, refused ? "refused" : "crashed", runId);
    } catch (logError) {
      console.error(`Could not write crash timeline: ${logError instanceof Error ? logError.message : String(logError)}`);
    }
    console.error(error instanceof Error ? error.message : String(error));
    return exitCodeFor(error);
  }
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  redactConsoleError();
  const crash = (error: unknown): void => {
    void (async () => {
      try { await logCrash(error, resolve("runs"), undefined, "crashed", currentRunId()); }
      catch (logError) { console.error(`Could not write crash timeline: ${logError instanceof Error ? logError.message : String(logError)}`); }
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    })();
  };
  process.on("unhandledRejection", crash);
  process.on("uncaughtException", crash);
  process.on("SIGHUP", () => {});
  process.exit(await main(process.argv.slice(2)));
}
