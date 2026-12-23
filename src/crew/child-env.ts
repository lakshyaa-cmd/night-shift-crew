import { basename } from "node:path";
import { stripProviderCredentialEnv } from "@future-agi/omega-core";

/**
 * The env for a child process: no provider or Sonar credentials, no webhooks; TIRION_* reaches only tirion,
 * and the GitHub tokens only gh and git push.
 */
export function childEnv(command: string, source: NodeJS.ProcessEnv = process.env, args: readonly string[] = []): NodeJS.ProcessEnv {
  const env = stripProviderCredentialEnv(source);
  const program = basename(command);
  for (const name of Object.keys(source)) {
    if (!name.startsWith("TIRION_")) continue;
    if (program === "tirion") env[name] = source[name];
    else delete env[name];
  }
  const github = program === "gh" || program === "git" && args[0] === "push";
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    if (github && source[name] !== undefined) env[name] = source[name];
    else delete env[name];
  }
  for (const name of Object.keys(env)) if (name.includes("WEBHOOK")) delete env[name];
  delete env.SONAR_TOKEN;
  return env;
}
