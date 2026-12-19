import { describe, expect, it } from "vitest";
import { loadConfig, validateConfig } from "../src/config.js";

const validConfig = {
  targetRepoPath: "../chrono",
  targetRepoSlug: "lakshyaa-cmd/chrono",
  baseBranch: "master",
  hours: 9,
  maxFiles: 3,
  budgetUsd: 5,
  model: "scripted",
  ruleAllowlist: ["typescript:S7773"],
  sabotageMutants: 3,
};

describe("config validation", () => {
  it("accepts valid configuration and loads the sample YAML", () => {
    expect(validateConfig(validConfig)).toEqual(validConfig);
    expect(loadConfig()).toEqual(validConfig);
  });

  it.each([
    ["targetRepoPath", ""],
    ["targetRepoSlug", null],
    ["baseBranch", 3],
    ["hours", 0],
    ["maxFiles", 1.5],
    ["budgetUsd", Number.NaN],
    ["model", " "],
    ["ruleAllowlist", ["valid", 2]],
    ["sabotageMutants", -1],
  ])("rejects invalid %s with a field-specific message", (field, value) => {
    expect(() => validateConfig({ ...validConfig, [field]: value })).toThrow(`field ${field}`);
  });

  it("rejects a non-object configuration", () => {
    expect(() => validateConfig(null)).toThrow("configuration must be an object");
  });
});
