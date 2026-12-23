import { format } from "node:util";
import { redactSecretValuesInText } from "@future-agi/omega-core";

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|WEBHOOK/;
const TOKEN_LIKE = /(?:ghp_|gho_|github_pat_|AIza)[A-Za-z0-9_-]{8,}|sq[pu]_[A-Za-z0-9_-]+/g;
const URL_USERINFO = /(:\/\/)[^\s/?#]+@/g;
const BEARER = /\b(Bearer )\s*\S+/gi;
const WEBHOOK_PATH = /(\/api\/webhooks\/)\S+/g;

/** Masks secret env values and token-like strings before text reaches a log. */
export function redact(text: string): string {
  const values = Object.entries(process.env)
    .flatMap(([name, value]) => SECRET_NAME.test(name) && value && value.length >= 8 ? [value] : [])
    // Longest first, so a value inside another cannot leave the rest of it behind.
    .sort((a, b) => b.length - a.length);
  const masked = values.reduce((result, value) => result.replaceAll(value, "[redacted]"), text);
  return redactSecretValuesInText(masked)
    .replace(URL_USERINFO, "$1[redacted]@")
    .replace(BEARER, "$1[redacted]")
    .replace(WEBHOOK_PATH, "$1[redacted]")
    .replace(TOKEN_LIKE, "[redacted]");
}

export function redactConsoleError(): void {
  const write = console.error.bind(console);
  console.error = (...args: unknown[]) => write(redact(format(...args)));
}
