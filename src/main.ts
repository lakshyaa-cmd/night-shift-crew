import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { dryRun } from "./crew/receipt.js";
import { runCrew } from "./crew/stages.js";
import { logCrash } from "./log/crash.js";

export function isDryRun(args: string[] = process.argv.slice(2)): boolean {
  return args.includes("--dry-run");
}

export function isHandoverOnly(args: string[] = process.argv.slice(2)): boolean {
  return args.includes("--handover-only");
}

export function envFilePath(cwd = process.cwd()): string | undefined {
  const localEnvPath = resolve(cwd, ".env");
  if (existsSync(localEnvPath)) return localEnvPath;
  const parentEnvPath = resolve(cwd, "../.env");
  return existsSync(parentEnvPath) ? parentEnvPath : undefined;
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  try {
    const envPath = envFilePath();
    if (envPath) process.loadEnvFile(envPath);
    if (!isHandoverOnly()) {
      const config = loadConfig();
      if (isDryRun()) await dryRun({ stateDir: resolve("runs/state") });
      else await runCrew({ config });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await logCrash(error, resolve("runs"));
    } catch (logError) {
      console.error(`Could not write crash timeline: ${logError instanceof Error ? logError.message : String(logError)}`);
    }
    console.error(message);
    process.exitCode = 1;
  }
}
