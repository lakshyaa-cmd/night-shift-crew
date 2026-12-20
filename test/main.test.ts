import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigLoadError, envFilePath, exitCodeFor, isDryRun } from "../src/main.js";
import { CrewAlreadyRunningError, isCrewLockHolder } from "../src/crew/stages.js";
import { logCrash } from "../src/log/crash.js";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function createEnvTree(): Promise<{ parent: string; cwd: string }> {
  const parent = await mkdtemp(join(tmpdir(), "night-shift-env-"));
  tempDirs.push(parent);
  const cwd = join(parent, "repo");
  await mkdir(cwd);
  return { parent, cwd };
}

describe("run lock and exit mapping", () => {
  it("recognizes src/main.ts at the end of an untruncated command longer than 200 characters", () => {
    const command = `${"worker --argument=value ".repeat(12)}src/main.ts`;
    expect(command.length).toBeGreaterThan(200);
    expect(isCrewLockHolder(42, "Mon Dec 21 10:00:00 2026", { command, startTime: "Mon Dec 21 10:00:00 2026" })).toBe(true);
  });

  it("requires a crew command and a matching process start time", () => {
    expect(isCrewLockHolder(42, "start A", { command: "node src/main.ts", startTime: "start B" })).toBe(false);
    expect(isCrewLockHolder(42, "start A", { command: "node unrelated.js", startTime: "start A" })).toBe(false);
  });

  it("maps config errors and lock refusal to stable exit codes", () => {
    expect(exitCodeFor(new ConfigLoadError("invalid config"))).toBe(2);
    expect(exitCodeFor(new CrewAlreadyRunningError(42))).toBe(3);
    expect(exitCodeFor(new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND sonarcloud.io"), { code: "ENOTFOUND" }) }))).toBe(1);
    expect(exitCodeFor(Object.assign(new Error("connection reset"), { code: "ECONNRESET" }))).toBe(1);
    expect(exitCodeFor(new Error("other"))).toBe(1);
  });
});

describe("isDryRun", () => {
  it("detects the dry-run flag", () => {
    expect(isDryRun(["--dry-run"])).toBe(true);
  });

  it("is false when the dry-run flag is absent", () => {
    expect(isDryRun([])).toBe(false);
  });
});

describe("logCrash", () => {
  it("logs an error in the persisted start-time folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-crash-"));
    tempDirs.push(root);
    await mkdir(join(root, "state"));
    await writeFile(join(root, "state/start-time"), "2026-12-20T12:00:00.000Z");
    await logCrash(new Error("bad stage"), root);
    expect(await readFile(join(root, "2026-12-20/timeline.log"), "utf8")).toContain(" | crew | crashed | - | - | - | - | - | bad stage");
  });

  it("logs a refused start with the refused step", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-crash-"));
    tempDirs.push(root);
    await logCrash(new Error("another crew is running"), root, () => new Date("2026-12-20T12:00:00.000Z"), "refused");
    expect(await readFile(join(root, "2026-12-20/timeline.log"), "utf8")).toContain(" | crew | refused | - | - | - | - | - | another crew is running");
  });

  it("logs in today's folder when start-time is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-crash-"));
    tempDirs.push(root);
    await logCrash("failure", root, () => new Date("2026-12-20T12:00:00.000Z"));
    expect(await readFile(join(root, "2026-12-20/timeline.log"), "utf8")).toContain(" | crew | crashed | - | - | - | - | - | failure");
  });
});

describe("envFilePath", () => {
  it("prefers the current directory .env over the parent .env", async () => {
    const { parent, cwd } = await createEnvTree();
    const localPath = join(cwd, ".env");
    await writeFile(join(parent, ".env"), "PARENT=1");
    await writeFile(localPath, "LOCAL=1");

    expect(envFilePath(cwd)).toBe(localPath);
  });

  it("falls back to the parent .env", async () => {
    const { parent, cwd } = await createEnvTree();
    const parentPath = join(parent, ".env");
    await writeFile(parentPath, "PARENT=1");

    expect(envFilePath(cwd)).toBe(parentPath);
  });

  it("returns undefined when neither .env exists", async () => {
    const { cwd } = await createEnvTree();

    expect(envFilePath(cwd)).toBeUndefined();
  });
});
