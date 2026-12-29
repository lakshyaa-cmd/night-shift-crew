import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigLoadError, isClaudeModel, loadConfig, validateConfig, validateSetup } from "../src/config.js";

const tempDirs: string[] = [];
afterEach(async () => { await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

const validConfig = {
  targetRepoPath: "../chrono",
  targetRepoSlug: "lakshyaa-cmd/chrono",
  baseBranch: "master",
  hours: 9,
  maxFiles: 40,
  budgetUsd: 5,
  maxCallUsd: 0.5,
  model: "scripted",
  ruleAllowlist: ["typescript:S7773"],
  sabotageMutants: 3,
  tirionProvider: "claude_code",
  tirionModel: "claude-sonnet-5-6",
  tirionUntil: "2026-12-24T00:00:00+05:30",
};

describe("config validation", () => {
  it("accepts valid configuration and loads the sample YAML", async () => {
    expect(validateConfig(validConfig)).toEqual(validConfig);
    const root = await mkdtemp(join(tmpdir(), "night-shift-config-"));
    tempDirs.push(root);
    await writeFile(join(root, "sample.yml"), [
      "targetRepoPath: ../chrono", "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master", "hours: 9", "maxFiles: 40",
      "budgetUsd: 5", "maxCallUsd: 0.5", "model: scripted", "ruleAllowlist:", "  - typescript:S7773", "sabotageMutants: 3",
      "tirionProvider: claude_code", "tirionModel: claude-sonnet-5-6", 'tirionUntil: "2026-12-24T00:00:00+05:30"', "",
    ].join("\n"));
    expect(loadConfig(join(root, "sample.yml"))).toEqual(validConfig);
  });

  it.each([
    ["targetRepoPath", ""],
    ["targetRepoSlug", null],
    ["baseBranch", 3],
    ["hours", 0],
    ["maxFiles", 1.5],
    ["budgetUsd", Number.NaN],
    ["maxCallUsd", 0],
    ["model", " "],
    ["ruleAllowlist", ["valid", 2]],
    ["sabotageMutants", -1],
    ["tirionProvider", undefined],
    ["tirionModel", " "],
    ["tirionUntil", undefined],
    ["tirionUntil", "2026-12-24T00:00:00"],
    ["tirionUntil", "2026-02-30T00:00:00+05:30"],
    ["tirionUntil", "2026-12-24T25:00:00+05:30"],
  ])("rejects invalid %s with a field-specific message", (field, value) => {
    expect(() => validateConfig({ ...validConfig, [field]: value })).toThrow(`field ${field}`);
  });

  it("rejects a non-object configuration", () => {
    expect(() => validateConfig(null)).toThrow("configuration must be an object");
  });

  it("rejects a per-call cap at or above the full budget", () => {
    expect(() => validateConfig({ ...validConfig, maxCallUsd: 5 })).toThrow("maxCallUsd must be less than budgetUsd");
  });

  it("preflights git, provider credentials, price, and a persisted start time", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-config-"));
    tempDirs.push(root);
    const targetRepoPath = join(root, "target");
    await mkdir(targetRepoPath);
    await mkdir(join(targetRepoPath, ".git"));
    const config = { ...validConfig, targetRepoPath };
    const previousGemini = process.env.GEMINI_API_KEY;
    const previousGoogle = process.env.GOOGLE_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    try {
      expect(() => validateSetup({ ...config, model: "google:gemini-2.5-flash" }, join(root, "start-time"))).toThrow("missing GEMINI_API_KEY or GOOGLE_API_KEY");
      expect(() => validateSetup({ ...config, model: "google:not-priced" }, join(root, "start-time"))).toThrow("no price for google:not-priced");
      await writeFile(join(root, "start-time"), "not a date");
      expect(() => validateSetup(config, join(root, "start-time"))).toThrow("Invalid persisted start time");
      await rm(join(targetRepoPath, ".git"), { recursive: true });
      expect(() => validateSetup(config, join(root, "missing-time"))).toThrow("Target repository has no .git directory");
      await writeFile(join(targetRepoPath, ".git"), "gitdir: elsewhere\n");
      expect(() => validateSetup(config, join(root, "missing-time"))).toThrow(ConfigLoadError);
    } finally {
      if (previousGemini === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = previousGemini;
      if (previousGoogle === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = previousGoogle;
    }
  });

  it("takes an optional coverage source of sonar or jest", () => {
    expect(validateConfig({ ...validConfig, coverageSource: "jest" }).coverageSource).toBe("jest");
    expect(validateConfig({ ...validConfig, coverageSource: "sonar" }).coverageSource).toBe("sonar");
    expect(validateConfig(validConfig)).not.toHaveProperty("coverageSource");
    expect(() => validateConfig({ ...validConfig, coverageSource: "istanbul" })).toThrow("field coverageSource");
  });

  it("needs ANTHROPIC_API_KEY for a Claude model", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-config-"));
    tempDirs.push(root);
    const targetRepoPath = join(root, "target");
    await mkdir(join(targetRepoPath, ".git"), { recursive: true });
    const config = { ...validConfig, targetRepoPath, model: "claude:claude-sonnet-5-5" };
    expect(isClaudeModel("claude:claude-sonnet-5-5")).toBe(true);
    expect(isClaudeModel("anthropic:claude-sonnet-5-5")).toBe(true);
    expect(isClaudeModel("google:gemini-2.5-flash")).toBe(false);
    try {
      vi.stubEnv("ANTHROPIC_API_KEY", "");
      expect(() => validateSetup(config, join(root, "start-time"))).toThrow("missing ANTHROPIC_API_KEY");
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
      expect(() => validateSetup(config, join(root, "start-time"))).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("wraps invalid YAML loading as a setup error", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-config-"));
    tempDirs.push(root);
    await writeFile(join(root, "bad.yml"), "broken: [");
    expect(() => loadConfig(join(root, "bad.yml"))).toThrow(ConfigLoadError);
  });
});
