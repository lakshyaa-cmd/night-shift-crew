import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { runCrew } from "./crew/stages.js";

export function isDryRun(args: string[] = process.argv.slice(2)): boolean {
  return args.includes("--dry-run");
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  const envPath = resolve("../.env");
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  if (isDryRun()) console.log("Dry run: environment loaded.");
  else await runCrew({ config: loadConfig() });
}
