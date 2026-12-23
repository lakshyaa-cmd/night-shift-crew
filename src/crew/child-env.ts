import { basename } from "node:path";
import { stripProviderCredentialEnv } from "@future-agi/omega-core";

/** The env for a child process: no provider or Sonar credentials; TIRION_* reaches only tirion. */
export function childEnv(command: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = stripProviderCredentialEnv(source);
  const tirion = basename(command) === "tirion";
  for (const name of Object.keys(source)) {
    if (!name.startsWith("TIRION_")) continue;
    if (tirion) env[name] = source[name];
    else delete env[name];
  }
  delete env.SONAR_TOKEN;
  return env;
}
