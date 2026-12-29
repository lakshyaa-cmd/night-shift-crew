import { existsSync, readFileSync, statSync } from "node:fs";
import { knownModelPrice } from "@future-agi/omega-core";
import { parse } from "yaml";

export class ConfigLoadError extends Error {}

export interface NightshiftConfig {
  targetRepoPath: string;
  targetRepoSlug: string;
  baseBranch: string;
  hours: number;
  maxFiles: number;
  budgetUsd: number;
  maxCallUsd: number;
  model: string;
  ruleAllowlist: string[];
  sabotageMutants: number;
  /** Where the Scout reads per-file coverage: SonarQube Cloud (default), or one local Jest coverage run of the target. */
  coverageSource?: "sonar" | "jest";
  tirionProvider: string;
  tirionModel: string;
  /** ISO time with offset; no Tirion call runs after it. */
  tirionUntil: string;
}

function isIsoWithOffset(value: string): boolean {
  const day = /^(\d{4}-\d{2}-\d{2})T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  // Date.parse rolls 02-30 over into March, so the day is checked on its own.
  return day !== undefined && Number.isFinite(Date.parse(value)) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}

export function validateConfig(value: unknown): NightshiftConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigLoadError("nightshift.yml: configuration must be an object");
  }

  const config = value as Record<string, unknown>;
  const stringField = (field: "targetRepoPath" | "targetRepoSlug" | "baseBranch" | "model" | "tirionProvider" | "tirionModel" | "tirionUntil"): string => {
    const result = config[field];
    if (typeof result !== "string" || result.trim() === "") {
      throw new ConfigLoadError(`nightshift.yml: field ${field} must be a non-empty string`);
    }
    return result;
  };
  const numberField = (field: "hours" | "maxFiles" | "budgetUsd" | "maxCallUsd" | "sabotageMutants"): number => {
    const result = config[field];
    if (typeof result !== "number" || !Number.isFinite(result) || result <= 0) {
      throw new ConfigLoadError(`nightshift.yml: field ${field} must be a positive finite number`);
    }
    if ((field === "maxFiles" || field === "sabotageMutants") && !Number.isInteger(result)) {
      throw new ConfigLoadError(`nightshift.yml: field ${field} must be a positive integer`);
    }
    return result;
  };

  const ruleAllowlist = config.ruleAllowlist;
  if (!Array.isArray(ruleAllowlist) || !ruleAllowlist.every((rule) => typeof rule === "string" && rule.trim() !== "")) {
    throw new ConfigLoadError("nightshift.yml: field ruleAllowlist must be an array of non-empty strings");
  }

  const budgetUsd = numberField("budgetUsd");
  const maxCallUsd = numberField("maxCallUsd");
  if (maxCallUsd >= budgetUsd) throw new ConfigLoadError("nightshift.yml: maxCallUsd must be less than budgetUsd");

  const coverageSource = config.coverageSource;
  if (coverageSource !== undefined && coverageSource !== "sonar" && coverageSource !== "jest") {
    throw new ConfigLoadError("nightshift.yml: field coverageSource must be sonar or jest");
  }

  const tirionUntil = stringField("tirionUntil");
  if (!isIsoWithOffset(tirionUntil)) throw new ConfigLoadError("nightshift.yml: field tirionUntil must be an ISO time with an offset");

  return {
    targetRepoPath: stringField("targetRepoPath"),
    targetRepoSlug: stringField("targetRepoSlug"),
    baseBranch: stringField("baseBranch"),
    hours: numberField("hours"),
    maxFiles: numberField("maxFiles"),
    budgetUsd,
    maxCallUsd,
    model: stringField("model"),
    ruleAllowlist,
    sabotageMutants: numberField("sabotageMutants"),
    ...(coverageSource === undefined ? {} : { coverageSource }),
    tirionProvider: stringField("tirionProvider"),
    tirionModel: stringField("tirionModel"),
    tirionUntil,
  };
}

export function loadConfig(path = "nightshift.yml"): NightshiftConfig {
  try { return validateConfig(parse(readFileSync(path, "utf8"))); }
  catch (error) {
    if (error instanceof ConfigLoadError) throw error;
    throw new ConfigLoadError(error instanceof Error ? error.message : String(error));
  }
}

export function assertModelPriced(model: string): void {
  if (model !== "scripted" && !knownModelPrice(model)) throw new ConfigLoadError(`no price for ${model}; pick a priced model`);
}

export function assertTargetRepo(path: string): void {
  let isDirectory = false;
  try { isDirectory = statSync(`${path}/.git`).isDirectory(); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  if (!isDirectory) throw new ConfigLoadError(`Target repository has no .git directory: ${path}`);
}

/** True for a model on Anthropic's own API (`claude:` or `anthropic:`). */
export function isClaudeModel(model: string): boolean {
  return model.startsWith("claude:") || model.startsWith("anthropic:");
}

export function validateSetup(config: NightshiftConfig, startTimePath = "runs/state/start-time"): void {
  assertModelPriced(config.model);
  if (config.model.startsWith("google:") && !process.env.GEMINI_API_KEY && !process.env.GOOGLE_API_KEY) {
    throw new ConfigLoadError("missing GEMINI_API_KEY or GOOGLE_API_KEY for configured Google model");
  }
  if (isClaudeModel(config.model) && !process.env.ANTHROPIC_API_KEY?.trim()) {
    throw new ConfigLoadError("missing ANTHROPIC_API_KEY for configured Claude model");
  }
  assertTargetRepo(config.targetRepoPath);
  if (existsSync(startTimePath)) {
    const value = readFileSync(startTimePath, "utf8");
    if (!Number.isFinite(new Date(value).getTime())) throw new ConfigLoadError(`Invalid persisted start time: ${startTimePath}`);
  }
}
