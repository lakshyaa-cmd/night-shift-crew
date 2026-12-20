import { readFileSync } from "node:fs";
import { parse } from "yaml";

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
}

export function validateConfig(value: unknown): NightshiftConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("nightshift.yml: configuration must be an object");
  }

  const config = value as Record<string, unknown>;
  const stringField = (field: "targetRepoPath" | "targetRepoSlug" | "baseBranch" | "model"): string => {
    const result = config[field];
    if (typeof result !== "string" || result.trim() === "") {
      throw new Error(`nightshift.yml: field ${field} must be a non-empty string`);
    }
    return result;
  };
  const numberField = (field: "hours" | "maxFiles" | "budgetUsd" | "maxCallUsd" | "sabotageMutants"): number => {
    const result = config[field];
    if (typeof result !== "number" || !Number.isFinite(result) || result <= 0) {
      throw new Error(`nightshift.yml: field ${field} must be a positive finite number`);
    }
    if ((field === "maxFiles" || field === "sabotageMutants") && !Number.isInteger(result)) {
      throw new Error(`nightshift.yml: field ${field} must be a positive integer`);
    }
    return result;
  };

  const ruleAllowlist = config.ruleAllowlist;
  if (!Array.isArray(ruleAllowlist) || !ruleAllowlist.every((rule) => typeof rule === "string" && rule.trim() !== "")) {
    throw new Error("nightshift.yml: field ruleAllowlist must be an array of non-empty strings");
  }

  return {
    targetRepoPath: stringField("targetRepoPath"),
    targetRepoSlug: stringField("targetRepoSlug"),
    baseBranch: stringField("baseBranch"),
    hours: numberField("hours"),
    maxFiles: numberField("maxFiles"),
    budgetUsd: numberField("budgetUsd"),
    maxCallUsd: numberField("maxCallUsd"),
    model: stringField("model"),
    ruleAllowlist,
    sabotageMutants: numberField("sabotageMutants"),
  };
}

export function loadConfig(path = "nightshift.yml"): NightshiftConfig {
  return validateConfig(parse(readFileSync(path, "utf8")));
}
