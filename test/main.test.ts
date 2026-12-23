import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { DurableRunController, DurableRunWorker, FileDurableRunStore } from "@future-agi/omega-core";
import { ConfigLoadError, envFilePath, exitCodeFor, isDryRun, main } from "../src/main.js";
import { CrewAlreadyRunningError, currentRunId, isCrewLockHolder, isLiveLockOwner } from "../src/crew/stages.js";
import { logCrash } from "../src/log/crash.js";

const execFile = promisify(execFileCallback);
const tempDirs: string[] = [];
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
// A timed-out test body keeps running after its hooks, so this file never goes back to the repo:
// there, main([]) would act on the real nightshift.yml and runs/. Here it finds no config and stops.
const neutralDir = await mkdtemp(join(tmpdir(), "night-shift-neutral-"));
const leaveTestDir = () => process.chdir(neutralDir);
afterAll(async () => {
  process.chdir(tmpdir());
  await rm(neutralDir, { recursive: true, force: true });
});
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

  it("treats a successful pid probe as held when ps cannot inspect it", async () => {
    await expect(isLiveLockOwner("start", () => {}, async () => { throw new Error("ps failed"); })).resolves.toBe(true);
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
    await logCrash(new Error("bad stage"), root, undefined, "crashed", "durable-run-1");
    expect(await readFile(join(root, "state/last-crash"), "utf8")).toMatch(/^durable-run-1\n[0-9a-f-]{36}$/);
    expect(await readFile(join(root, "2026-12-20/timeline.log"), "utf8")).toContain(" | crew | crashed | - | - | - | - | - | bad stage");
  });

  it("still logs a crash if the last-crash receipt cannot be written", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-crash-"));
    tempDirs.push(root);
    await mkdir(join(root, "state"));
    await mkdir(join(root, "state/last-crash"));
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { await logCrash(new Error("crashed"), root, () => new Date("2026-12-20T12:00:00.000Z"), "crashed", "run-1"); }
    finally { console.error = log; }
    expect(errors.join(" ")).toContain("Could not record crashed run");
    expect(await readFile(join(root, "2026-12-20/timeline.log"), "utf8")).toContain(" | crew | crashed | - | - | - | - | - | crashed");
  });

  it("logs in today's folder when the stored start time is invalid", async () => {
    const root = await mkdtemp(join(tmpdir(), "night-shift-crash-"));
    tempDirs.push(root);
    await mkdir(join(root, "state"));
    await writeFile(join(root, "state/start-time"), "not a date");
    await logCrash("failure", root, () => new Date("2026-12-20T12:00:00.000Z"));
    expect(await readFile(join(root, "2026-12-20/timeline.log"), "utf8")).toContain("failure");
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

describe("main", () => {
  afterEach(leaveTestDir);

  it("cannot act on the real repo once the cleanup hook has run", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    leaveTestDir();
    // Checked before main([]), which must never run inside the repo.
    expect(relative(repoRoot, process.cwd()).startsWith("..")).toBe(true);
    const listing = async () => (await readdir(join(repoRoot, "runs"), { recursive: true })).sort();
    const before = await listing();
    const log = console.error;
    console.error = () => {};
    try { expect(await main([])).toBe(2); } finally { console.error = log; }
    expect(await listing()).toEqual(before);
  });

  it("runs handover-only without loading config and returns zero", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    expect(await main(["--handover-only"])).toBe(0);
  });

  it("runs dry-run in process", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    const output: string[] = [];
    const log = console.log;
    console.log = (text: string) => output.push(text);
    try { expect(await main(["--dry-run"])).toBe(0); } finally { console.log = log; }
    expect(output).toEqual(["resume receipt: fresh start, nothing to resume"]);
  });

  it("refuses an unpriced model with config exit code 2", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    await writeFile(join(cwd, "nightshift.yml"), "targetRepoPath: missing\ntargetRepoSlug: example/repo\nbaseBranch: main\nhours: 1\nmaxFiles: 1\nbudgetUsd: 1\nmaxCallUsd: 0.1\nmodel: unknown-unpriced-model\nruleAllowlist: []\nsabotageMutants: 1\ntirionProvider: claude_code\ntirionModel: claude-sonnet-5-6\ntirionUntil: 2026-12-24T00:00:00+05:30\n");
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { expect(await main([])).toBe(2); } finally { console.error = log; }
    expect(errors.join(" ")).toContain("no price for unknown-unpriced-model; pick a priced model");
    await expect(readFile(join(cwd, "runs/state/start-time"), "utf8")).rejects.toThrow();
    await expect(readFile(join(cwd, "runs/state/crew.lock"), "utf8")).rejects.toThrow();
  });

  it("returns 2 for a target without a .git directory", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    await writeFile(join(cwd, "nightshift.yml"), "targetRepoPath: missing\ntargetRepoSlug: example/repo\nbaseBranch: main\nhours: 1\nmaxFiles: 1\nbudgetUsd: 1\nmaxCallUsd: 0.01\nmodel: scripted\nruleAllowlist: []\nsabotageMutants: 1\ntirionProvider: claude_code\ntirionModel: claude-sonnet-5-6\ntirionUntil: 2026-12-24T00:00:00+05:30\n");
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { expect(await main([])).toBe(2); } finally { console.error = log; }
    expect(errors.join(" ")).toContain("Target repository has no .git directory");
  });

  it("returns 1 for a runtime error", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    const target = join(cwd, "target");
    await execFile("git", ["init", target]);
    await execFile("git", ["-C", target, "remote", "add", "origin", "https://github.com/other/repo.git"]);
    await writeFile(join(cwd, "nightshift.yml"), `targetRepoPath: ${target}\ntargetRepoSlug: example/repo\nbaseBranch: main\nhours: 1\nmaxFiles: 1\nbudgetUsd: 1\nmaxCallUsd: 0.01\nmodel: scripted\nruleAllowlist: []\nsabotageMutants: 1\ntirionProvider: claude_code\ntirionModel: claude-sonnet-5-6\ntirionUntil: 2026-12-24T00:00:00+05:30\n`);
    const errors: unknown[] = [];
    const log = console.error;
    const info = console.log;
    console.error = (...args: unknown[]) => errors.push(args);
    console.log = () => {};
    try { expect(await main([])).toBe(1); } finally { console.error = log; console.log = info; }
    expect(errors.join(" ")).toContain("Refusing target origin");
  });

  it("records the active run when a dispatch error reaches main", async () => {
    const { parent, cwd } = await createEnvTree();
    process.chdir(cwd);
    const origin = join(parent, "origin.git");
    const target = join(cwd, "target");
    const url = "https://github.com/example/repo.git";
    await execFile("git", ["init", "--bare", "-b", "main", origin]);
    await execFile("git", ["init", "-b", "main", target]);
    await execFile("git", ["-C", target, "remote", "add", "origin", url]);
    await execFile("git", ["-C", target, "config", `url.${origin}.insteadOf`, url]);
    await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial"]);
    await execFile("git", ["-C", target, "push", "origin", "main"]);
    await writeFile(join(cwd, "nightshift.yml"), `targetRepoPath: ${target}\ntargetRepoSlug: example/repo\nbaseBranch: main\nhours: 1\nmaxFiles: 1\nbudgetUsd: 1\nmaxCallUsd: 0.01\nmodel: scripted\nruleAllowlist: []\nsabotageMutants: 1\ntirionProvider: claude_code\ntirionModel: claude-sonnet-5-6\ntirionUntil: 2026-12-24T00:00:00+05:30\n`);
    const dispatch = vi.spyOn(DurableRunController.prototype, "dispatch").mockRejectedValue(new Error("dispatch blew up"));
    const log = console.error;
    const info = console.log;
    console.error = () => {};
    console.log = () => {};
    try { expect(await main([])).toBe(1); } finally { console.error = log; console.log = info; dispatch.mockRestore(); }
    const [run] = await new FileDurableRunStore(join(cwd, "runs/state/runs.json")).list();
    expect((await readFile(join(cwd, "runs/state/last-crash"), "utf8")).split("\n")[0]).toBe(run!.id);
    expect(currentRunId()).toBe(run!.id);

    // The next run starts with no active run, and a throwing startup worker sets it again.
    const worker = vi.spyOn(DurableRunWorker.prototype, "run").mockRejectedValue(new Error("worker blew up"));
    console.error = () => {};
    console.log = () => {};
    try {
      await rm(join(cwd, "runs/state/last-crash"));
      expect(await main([])).toBe(1);
      expect((await readFile(join(cwd, "runs/state/last-crash"), "utf8")).split("\n")[0]).toBe(run!.id);
    } finally { console.error = log; console.log = info; worker.mockRestore(); }
  });

  it("returns 3 when a live crew lock refuses the run", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    const target = join(cwd, "target");
    await mkdir(target);
    await execFile("git", ["init", target]);
    await writeFile(join(cwd, "nightshift.yml"), `targetRepoPath: ${target}\ntargetRepoSlug: example/repo\nbaseBranch: main\nhours: 1\nmaxFiles: 1\nbudgetUsd: 1\nmaxCallUsd: 0.01\nmodel: scripted\nruleAllowlist: []\nsabotageMutants: 1\ntirionProvider: claude_code\ntirionModel: claude-sonnet-5-6\ntirionUntil: 2026-12-24T00:00:00+05:30\n`);
    const startTime = (await execFile("ps", ["-ww", "-p", String(process.pid), "-o", "lstart="], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } })).stdout.trim();
    await mkdir(join(cwd, "runs/state"), { recursive: true });
    await writeFile(join(cwd, "runs/state/crew.lock"), JSON.stringify({ pid: process.pid, startTime }));
    const originalTz = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { expect(await main([])).toBe(3); } finally { console.error = log; if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz; }
    expect(errors.join(" ")).toContain("another crew is running");
  });

  it("reports a crash-log write failure while returning the config error code", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    await writeFile(join(cwd, "runs"), "not a directory");
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { expect(await main([])).toBe(2); } finally { console.error = log; }
    expect(errors.join(" ")).toContain("Could not write crash timeline");
  });

  it("returns setup exit code 2 when .env loading fails", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    await mkdir(join(cwd, ".env"));
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { expect(await main([])).toBe(2); } finally { console.error = log; }
    expect(errors.join(" ")).toContain("Could not load .env");
  });

  it("returns config-error exit code 2 and logs the error", async () => {
    const { cwd } = await createEnvTree();
    process.chdir(cwd);
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try { expect(await main([])).toBe(2); } finally { console.error = log; }
    expect(errors.join(" ")).toContain("nightshift.yml");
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
