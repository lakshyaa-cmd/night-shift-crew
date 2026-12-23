import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { execFile as execFileCallback, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agent, createOmega, tool } from "@future-agi/omega-sdk";
import { DurableRunController, FileDurableRunStore, OmegaSpendBudgetExceededError, type DurableRunRecord, type ModelProvider, type ModelRequest } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { CrewAlreadyRunningError, nextAttempt, pauseFitsHours, runCrew as runRealCrew, sameFailurePause, type CrewOptions } from "../src/crew/stages.js";
import { stubStageWork } from "./stage-work.js";
import { nightSpentUsd } from "../src/crew/budget.js";
import { buildReceipt, dryRun, formatReceipt } from "../src/crew/receipt.js";
import { defaultGitDependencies } from "../src/crew/git.js";
import { ConfigLoadError } from "../src/config.js";

// Passes through unless a test sets a stand-in for the paid provider.
const paidStub = vi.hoisted(() => ({ provider: undefined as unknown }));
vi.mock("@future-agi/omega-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@future-agi/omega-core")>();
  return { ...actual, createProviderFromModel: (model: string) => (paidStub.provider as ModelProvider | undefined) ?? actual.createProviderFromModel(model) };
});

const execFile = promisify(execFileCallback);

// Every stage does stub work unless a test says otherwise.
const runCrew = (options: CrewOptions) => runRealCrew({ stageWork: stubStageWork, ...options });

const tempDirs: string[] = [];
const children: ReturnType<typeof spawn>[] = [];
const originalOmegaHome = process.env.OMEGA_HOME;
async function tempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "night-shift-crew-"));
  tempDirs.push(path);
  process.env.OMEGA_HOME = join(path, "omega");
  return path;
}
afterEach(async () => {
  paidStub.provider = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (originalOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = originalOmegaHome;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await Promise.all(children.splice(0).map(async (child) => {
    if (child.exitCode === null && child.signalCode === null) await once(child, "close");
  }));
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baseConfig = {
  targetRepoPath: "", targetRepoSlug: "lakshyaa-cmd/chrono", baseBranch: "master",
  hours: 1, maxFiles: 1, budgetUsd: 5, maxCallUsd: 0.01, model: "scripted", ruleAllowlist: [], sabotageMutants: 3,
};

async function initTarget(root: string): Promise<string> {
  const target = join(root, "target");
  const origin = join(root, "lakshyaa-cmd", "chrono.git");
  await mkdir(dirname(origin), { recursive: true });
  await execFile("git", ["init", "--bare", "-b", "master", origin]);
  await mkdir(target, { recursive: true });
  await execFile("git", ["init", "-b", "master", target]);
  await execFile("git", ["-C", target, "remote", "add", "origin", "https://github.com/lakshyaa-cmd/chrono.git"]);
  await execFile("git", ["-C", target, "config", `url.${origin}.insteadOf`, "https://github.com/lakshyaa-cmd/chrono.git"]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial"]);
  await execFile("git", ["-C", target, "push", "-u", "origin", "master"]);
  await writeFile(join(target, "tracked.txt"), "original\n");
  await execFile("git", ["-C", target, "add", "tracked.txt"]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "tracked file"]);
  await execFile("git", ["-C", target, "push", "origin", "master"]);
  return target;
}

async function testConfig(root: string) {
  return { ...baseConfig, targetRepoPath: await initTarget(root) };
}

function spawnCrew(root: string, delayMs: number, stageCostUsd = 0, failStage?: { item: string; stage: string; times?: number }, retryDelaysMs: [number, number] = [60_000, 300_000]) {
  const configPath = join(root, "nightshift.yml");
  const runsDir = join(root, "runs");
  const code = `import { stubStageWork } from ${JSON.stringify(pathToFileURL(join(repoRoot, "test/stage-work.ts")).href)}; import { runCrew } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/crew/stages.ts")).href)}; import { loadConfig } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/config.ts")).href)}; await runCrew({ stageWork: stubStageWork, config: loadConfig(${JSON.stringify(configPath)}), runsDir: ${JSON.stringify(runsDir)}, stateDir: ${JSON.stringify(join(runsDir, "state"))}, delayMs: ${delayMs}, stageCostUsd: ${stageCostUsd}, failStage: ${JSON.stringify(failStage)}, retryDelaysMs: ${JSON.stringify(retryDelaysMs)}, gitDependencies: { exec: async (cmd, args, cwd) => { if (cmd === "lsof") throw Object.assign(new Error("none"), { code: 1, stdout: "" }); return (await import("node:child_process")).execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim(); }, sleep: async () => {} } });`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", code], {
    cwd: root,
    env: { ...process.env, OMEGA_HOME: join(root, "omega") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  return { child, output: () => output };
}

async function waitForInterruptedStage(root: string, processHandle: ReturnType<typeof spawnCrew>): Promise<void> {
  const startPath = join(root, "runs/state/start-time");
  const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const started = await readFile(startPath, "utf8").catch(() => "");
    const startDate = started ? new Date(started) : new Date(Number.NaN);
    const dateDir = [startDate.getFullYear(), String(startDate.getMonth() + 1).padStart(2, "0"), String(startDate.getDate()).padStart(2, "0")].join("-");
    const log = Number.isFinite(startDate.getTime()) ? await readFile(join(root, "runs", dateDir, "timeline.log"), "utf8").catch(() => "") : "";
    const records = await store.list();
    if (log.includes("handoff item-1: test complete") && records.some((run) => run.metadata?.stage === "sabotage" && run.status === "running")) return;
    if (processHandle.child.exitCode !== null || processHandle.child.signalCode !== null) throw new Error(`Crew exited early: ${processHandle.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for the sabotage stage: ${processHandle.output()}`);
}

function receiptRecord(item: string, stage: string, status: string, overrides: Partial<DurableRunRecord> = {}): DurableRunRecord {
  return {
    id: `${item}-${stage}`, agent: {} as DurableRunRecord["agent"], input: { input: "{}" }, status: status as DurableRunRecord["status"],
    sessionId: "session", traceId: "trace", createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
    checkpoints: [], metadata: { item, stage },
    ...(status === "succeeded" ? { output: { content: "{}", toolResults: [{ ok: true, content: "{}" }] } as unknown as DurableRunRecord["output"] } : {}), ...overrides,
  };
}

describe("stage retry decisions", () => {
  it("pauses only for consecutive matching give-ups, and resumes the remaining pause", () => {
    const now = Date.parse("2026-12-20T00:15:00.000Z");
    const first = receiptRecord("item-1", "test", "failed", { error: "same", metadata: { item: "item-1", stage: "test", attempt: 3, gaveUp: true } });
    const second = receiptRecord("item-2", "test", "failed", { error: "same", endedAt: "2026-12-20T00:05:00.000Z", metadata: { item: "item-2", stage: "test", attempt: 3 } });
    expect(sameFailurePause([first, second], "item-2", "same", now, 900_000)).toEqual({ kind: "pause", recordId: second.id, waitMs: 300_000 });
    expect(sameFailurePause([first, { ...second, error: "different" }], "item-2", "different", now, 900_000)).toEqual({ kind: "none" });
    const used = { ...second, metadata: { ...second.metadata, pausedRetry: true, pauseConsumed: true } };
    expect(sameFailurePause([first, used], "item-2", "same", now, 900_000)).toEqual({ kind: "none" });
    const pending = { ...second, metadata: { ...second.metadata, pausedRetry: true, pauseStartedAt: "2026-12-20T00:05:00.000Z" } };
    expect(sameFailurePause([first, pending], "item-2", "same", now, 900_000)).toEqual({ kind: "pause", recordId: second.id, waitMs: 300_000 });
    expect(sameFailurePause([], "item-1", "same", now, 900_000)).toEqual({ kind: "none" });
    const invalidTime = { ...second, updatedAt: "not a date", endedAt: undefined };
    expect(sameFailurePause([first, invalidTime], "item-2", "same", now, 900_000)).toEqual({ kind: "pause", recordId: second.id, waitMs: 900_000 });
    expect(sameFailurePause([first, second], "legacy-item", "same", now, 900_000)).toEqual({ kind: "none" });
  });


  it("treats an Omega-succeeded record without exactly one successful tool result as failed", () => {
    const record = receiptRecord("item-1", "test", "succeeded", { endedAt: "2026-12-20T00:00:00.000Z", output: { content: "", toolResults: [{ id: "tool-1", name: "test_work", ok: false, content: "failed" }] } as unknown as DurableRunRecord["output"] });
    expect(nextAttempt([record], "item-1", "test", [60_000, 300_000], Date.parse("2026-12-20T00:00:30.000Z"))).toEqual({ kind: "run", attempt: 2, waitMs: 30_000, series: 0 });
    expect(buildReceipt([record]).find((row) => row.stage === "test")?.status).toBe("retry pending");
    expect(nextAttempt([receiptRecord("item-1", "test", "succeeded")], "item-1", "test", [60_000, 300_000], Date.now())).toEqual({ kind: "done"});
  });

  it("does not retry budget-stopped or newly over-budget failed records", () => {
    for (const status of ["cancelled", "failed"]) {
      const record = receiptRecord("item-1", "test", status, { error: "stopped: budget", metadata: { item: "item-1", stage: "test", attempt: 1 } });
      expect(nextAttempt([record], "item-1", "test", [0, 0], Date.now())).toEqual({ kind: "budget" });
    }
    const ordinaryFailure = receiptRecord("item-1", "test", "failed", { error: "failure" });
    expect(nextAttempt([ordinaryFailure], "item-1", "test", [0, 0], Date.now(), true)).toEqual({ kind: "budget" });
    const stoppedOne = receiptRecord("item-1", "test", "failed", { error: "stopped: budget", metadata: { item: "item-1", stage: "test", pausedRetry: true } });
    const stoppedTwo = receiptRecord("item-2", "test", "failed", { error: "stopped: budget", metadata: { item: "item-2", stage: "test", pausedRetry: true } });
    expect(sameFailurePause([stoppedOne, stoppedTwo], "item-2", "stopped: budget", Date.now(), 900_000)).toEqual({ kind: "none" });
  });

  it("never ends the report on a budget stop", () => {
    for (const [status, error] of [["failed", "stopped: budget (refused)"], ["cancelled", "stopped: budget"], ["cancelled", ""]] as const) {
      const record = receiptRecord("item-1", "report", status, { error, metadata: { item: "item-1", stage: "report", attempt: 3 } });
      expect(nextAttempt([record], "item-1", "report", [60_000, 300_000], Date.now(), true)).toEqual({ kind: "run", attempt: 4, waitMs: 0, series: 0 });
    }
    expect(nextAttempt([receiptRecord("item-1", "test", "cancelled")], "item-1", "test", [0, 0], Date.now())).toEqual({ kind: "budget" });
  });

  it("does not retry a record explicitly marked gave up", () => {
    const record = receiptRecord("item-1", "test", "failed", { error: "final", metadata: { item: "item-1", stage: "test", attempt: 1, gaveUp: true } });
    expect(nextAttempt([record], "item-1", "test", [60_000, 300_000], Date.now())).toEqual({ kind: "gaveUp", reason: "final" });
    expect(buildReceipt([record]).find((row) => row.stage === "test")?.status).toBe("gave up");
  });

  it("uses the full delay when endedAt is absent or the clock moved backwards", () => {
    const noEnd = receiptRecord("item-1", "test", "failed");
    const futureEnd = receiptRecord("item-1", "test", "failed", { endedAt: "2026-12-20T02:00:00.000Z" });
    const noEndDecision = nextAttempt([noEnd], "item-1", "test", [60_000, 300_000], Date.parse("2026-12-20T00:00:00.000Z"));
    const futureDecision = nextAttempt([futureEnd], "item-1", "test", [60_000, 300_000], Date.parse("2026-12-20T00:00:00.000Z"));
    expect(noEndDecision.kind === "run" ? noEndDecision.waitMs : -1).toBe(60_000);
    expect(futureDecision.kind === "run" ? futureDecision.waitMs : -1).toBe(60_000);
  });

  it("treats old records as attempt one and calculates remaining or elapsed backoff", () => {
    const failed = receiptRecord("item-1", "test", "failed", { endedAt: "2026-12-20T00:00:08.000Z", error: "temporary" });
    expect(nextAttempt([], "item-1", "test", [60_000, 300_000], Date.parse("2026-12-20T00:01:00.000Z"))).toEqual({ kind: "run", attempt: 1, waitMs: 0, series: 0 });
    expect(nextAttempt([failed], "item-1", "test", [60_000, 300_000], Date.parse("2026-12-20T00:00:30.000Z"))).toEqual({ kind: "run", attempt: 2, waitMs: 38_000, series: 0 });
    expect(nextAttempt([failed], "item-1", "test", [60_000, 300_000], Date.parse("2026-12-20T00:01:08.000Z"))).toEqual({ kind: "run", attempt: 2, waitMs: 0, series: 0 });
    expect(nextAttempt([receiptRecord("item-1", "test", "failed", { metadata: { item: "item-1", stage: "test", attempt: 3 }, error: "final" })], "item-1", "test", [60_000, 300_000], Date.now())).toEqual({ kind: "gaveUp", reason: "final" });
  });
});

describe("resume receipt", () => {
  it("maps statuses, fills missing stages, and formats the summary", () => {
    const records = ["succeeded", "queued", "running", "failed", "paused", "cancelled", "waiting_for_input"].map((status, index) =>
      receiptRecord("item-1", ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"][index]!, status));
    const rows = buildReceipt(records);
    expect(rows.map((row) => row.status)).toEqual(["done-skipped", "resumed", "resumed", "retry pending", "paused", "stopped: budget", "waiting_for_input"]);
    expect(formatReceipt(rows)).toContain("resume receipt: done-skipped 1, resumed 2, pending 0, retry pending 1, gave up 0, stopped: budget 1, time saved 0s");
    expect(formatReceipt([])).toBe("resume receipt: fresh start, nothing to resume");
  });

  it("shows a paused item as retry pending until its pause is consumed", () => {
    const metadata = { item: "item-1", stage: "test", attempt: 3, gaveUp: true, pausedRetry: true };
    const rows = buildReceipt([receiptRecord("item-1", "test", "failed", { error: "same", metadata })]);
    expect(rows.find((row) => row.stage === "test")?.status).toBe("retry pending (paused)");
    expect(formatReceipt(rows)).toContain("retry pending 1, gave up 0");
    const used = buildReceipt([receiptRecord("item-1", "test", "failed", { error: "same", metadata: { ...metadata, pauseConsumed: true } })]);
    expect(used.find((row) => row.stage === "test")?.status).toBe("gave up");
  });

  it("uses the last checkpoint then record id and calculates saved time", () => {
    const records = [
      receiptRecord("item-1", "scout", "succeeded", { startedAt: "2026-12-20T00:00:00Z", endedAt: "2026-12-20T00:00:12Z", checkpoints: [{ id: "first", status: "running", reason: "", createdAt: "" }, { id: "last", status: "succeeded", reason: "", createdAt: "" }] }),
      receiptRecord("item-1", "test", "succeeded", { endedAt: "2026-12-20T00:00:02Z" }),
    ];
    const rows = buildReceipt(records);
    expect(rows[0]).toMatchObject({ checkpoint: "last", savedMs: 12_000 });
    expect(rows[1]).toMatchObject({ checkpoint: "item-1-test", savedMs: 2_000 });
    expect(rows[2]).toMatchObject({ checkpoint: "-", savedMs: 0 });
    expect(buildReceipt([receiptRecord("item-2", "scout", "succeeded")])[0]?.savedMs).toBe(0);
  });

  it("prints a fresh start without creating absent state", async () => {
    const root = await tempDir();
    const stateDir = join(root, "missing-state");
    const output: string[] = [];
    const log = console.log;
    console.log = (text: string) => output.push(text);
    try { await dryRun({ stateDir }); } finally { console.log = log; }
    expect(output).toEqual(["resume receipt: fresh start, nothing to resume"]);
    await expect(readFile(join(stateDir, "runs.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(root, "timeline.log"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("dry run only reads and prints existing state", async () => {
    const root = await tempDir();
    const config = await testConfig(root);
    const runsDir = join(root, "runs");
    const stateDir = join(runsDir, "state");
    await runCrew({ config, runsDir, stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const statePath = join(stateDir, "runs.json");
    const before = await readFile(statePath);
    const logPath = join(runsDir, "2026-12-20", "timeline.log");
    await rm(logPath);
    const gitBefore = (await execFile("git", ["-C", config.targetRepoPath, "status", "--porcelain"])).stdout;
    const output: string[] = [];
    const log = console.log;
    console.log = (text: string) => output.push(text);
    try { await dryRun({ stateDir }); } finally { console.log = log; }
    expect(output[0]).toContain("resume receipt: done-skipped 7");
    expect(await readFile(statePath)).toEqual(before);
    await expect(readFile(logPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await execFile("git", ["-C", config.targetRepoPath, "status", "--porcelain"])).stdout).toBe(gitBefore);
  });
});

describe("durable work item stages", () => {
  it("allows only one runCrew call per state directory and releases its lock", async () => {
    const root = await tempDir();
    const config = await testConfig(root);
    const options = { config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 20, now: () => new Date("2026-12-20T12:00:00.000Z") };
    const results = await Promise.allSettled([runCrew(options), runCrew(options)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected");
    expect(refused?.status).toBe("rejected");
    if (refused?.status === "rejected") expect(refused.reason).toBeInstanceOf(CrewAlreadyRunningError);
    await expect(readFile(join(options.stateDir, "crew.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["2147483647", "", "garbage"])("reclaims stale lock content %j", async (contents) => {
    const root = await tempDir();
    const config = await testConfig(root);
    const runsDir = join(root, "runs");
    const stateDir = join(runsDir, "state");
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "crew.lock"), contents);
    await runCrew({ config, runsDir, stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    await expect(readFile(join(stateDir, "crew.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain("removed stale crew lock");
  });

  it("reclaims a lock held by a live non-crew process", async () => {
    const root = await tempDir();
    const config = await testConfig(root);
    const runsDir = join(root, "runs");
    const stateDir = join(runsDir, "state");
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "crew.lock"), String(process.ppid));
    await runCrew({ config, runsDir, stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain("removed stale crew lock");
  });

  it("removes stale lock temps but keeps our own until cleanup", async () => {
    const root = await tempDir();
    const config = await testConfig(root);
    const runsDir = join(root, "runs");
    const stateDir = join(runsDir, "state");
    await mkdir(stateDir, { recursive: true });
    const staleTemp = join(stateDir, "crew.lock.2147483647.abandoned");
    const ownTemp = join(stateDir, `crew.lock.${process.pid}.leftover`);
    await writeFile(staleTemp, "2147483647");
    await writeFile(ownTemp, String(process.pid));
    const run = runCrew({ config, runsDir, stateDir, delayMs: 200, now: () => new Date("2026-12-20T12:00:00.000Z") });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await readFile(join(stateDir, "crew.lock"), "utf8").catch(() => "")) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await expect(readFile(staleTemp)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(ownTemp, "utf8")).toBe(String(process.pid));
    await run;
    await expect(readFile(ownTemp)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("treats a live process as a lock holder only when its command and start time match", async () => {
    const { isCrewLockHolder } = await import("../src/crew/stages.js");
    expect(isCrewLockHolder(process.pid, "same", { command: "node src/main.ts", startTime: "same" })).toBe(true);
    expect(isCrewLockHolder(process.pid, "old", { command: "node src/main.ts", startTime: "new" })).toBe(false);
  });

  it("releases the crew lock when setup throws", async () => {
    const root = await tempDir();
    const runsDir = join(root, "runs");
    const stateDir = join(runsDir, "state");
    const config = { ...baseConfig, targetRepoPath: join(root, "missing-target") };
    await expect(runCrew({ config, runsDir, stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") })).rejects.toThrow("Target repository has no .git directory");
    await expect(readFile(join(stateDir, "crew.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("runs the seven stages once with prior succeeded outputs in each handoff", async () => {
    const root = await tempDir();
    const now = () => new Date("2026-12-20T12:00:00.000Z");
    const config = await testConfig(root);
    await runCrew({ config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, now });
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    expect(records).toHaveLength(7);
    expect(records.every((record) => record.status === "succeeded" && record.metadata?.item === "item-1")).toBe(true);
    expect(records.map((record) => record.metadata?.stage)).toEqual(["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"]);
    for (const [index, record] of records.entries()) {
      const handoff = JSON.parse(record.input.input as string) as { item: string; file: string; previous: { stage: string; output: unknown }[] };
      expect(handoff).toMatchObject({ item: "item-1", file: index ? "placeholder.ts" : "pending.ts" });
      expect(handoff.previous.map((entry) => entry.stage)).toEqual(records.slice(0, index).map((entry) => entry.metadata?.stage));
      expect(handoff.previous).toHaveLength(index);
    }
    const timeline = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(timeline.trim().split("\n")).toHaveLength(10);
    expect(timeline).toContain(" | crew | files | - | - | - | - | - | stopped: maxFiles reached");
  });

  it("keeps and warns once about untracked files outside src/test", async () => {
    const root = await tempDir();
    const runsDir = join(root, "runs");
    const target = await initTarget(root);
    await writeFile(join(target, "outside.txt"), "leave me\n");
    await runCrew({ config: { ...baseConfig, targetRepoPath: target, maxFiles: 2 }, runsDir, stateDir: join(runsDir, "state"), delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const timeline = await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8");
    const warnings = timeline.split("\n").filter((line) => line.includes("ignoring untracked files outside src/ and test/:"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("outside.txt");
    expect(await readFile(join(target, "outside.txt"), "utf8")).toBe("leave me\n");
  });

  it("ignores manual-kill recovery without a crash-handler receipt", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const target = await initTarget(root);
    const sourceTool = tool({ name: "test_work", description: "test", inputSchema: { handoff: "string" }, execute: () => ({ tests: "done", note: "done" }) });
    const sourceAgent = agent({ id: "night-shift-test", name: "Night Shift test", instructions: "test", model: "scripted", tools: [sourceTool] });
    const controller = new DurableRunController({ runtime: createOmega({ agents: [sourceAgent], providers: [functionModel({ id: "scripted", respond: () => ({ content: "{}" }) })] }).runtime, store });
    const record = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [], attempt: 1 }) }, { metadata: { item: "item-1", stage: "test", attempt: 1, recoveries: 1 } });
    await controller.claim(record.id);
    await runCrew({ config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0], now: () => new Date("2026-12-20T12:00:00.000Z") });
    expect((await store.list()).find((entry) => entry.id === record.id)).toMatchObject({ status: "succeeded", metadata: { recoveries: 1 } });
  });

  async function interruptedRun(metadata: Record<string, string | number>) {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const target = await initTarget(root);
    const sourceTool = tool({ name: "test_work", description: "test", inputSchema: { handoff: "string" }, execute: () => ({ tests: "done", note: "done" }) });
    const sourceAgent = agent({ id: "night-shift-test", name: "Night Shift test", instructions: "test", model: "scripted", tools: [sourceTool] });
    const controller = new DurableRunController({ runtime: createOmega({ agents: [sourceAgent], providers: [functionModel({ id: "scripted", respond: () => ({ content: "{}" }) })] }).runtime, store });
    const record = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [], attempt: 1 }) }, { metadata: { item: "item-1", stage: "test", attempt: 1, ...metadata } });
    await controller.claim(record.id);
    const options = { config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z") };
    const stored = async () => (await store.list()).find((entry) => entry.id === record.id);
    return { options, record, stored, crashPath: join(stateDir, "last-crash") };
  }

  it("keeps the crash receipt when the crew dies before the recovery count is stored", async () => {
    const { options, record, stored, crashPath } = await interruptedRun({ recoveries: 1 });
    await writeFile(crashPath, `${record.id}\ncrash-1`);
    const gitDependencies = { ...defaultGitDependencies, prepared: async () => { throw new Error("killed"); } };
    await expect(runCrew({ ...options, gitDependencies })).rejects.toThrow("killed");
    expect(await readFile(crashPath, "utf8")).toBe(`${record.id}\ncrash-1`);
    expect((await stored())?.metadata?.recoveries).toBe(1);
    await runCrew(options);
    expect(await stored()).toMatchObject({ status: "failed", error: "crashed the crew twice", metadata: { recoveries: 2 } });
    await expect(readFile(crashPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not count a crash twice when the crew dies before removing the receipt", async () => {
    const { options, record, stored, crashPath } = await interruptedRun({ recoveries: 1, lastCrashId: "crash-1" });
    await writeFile(crashPath, `${record.id}\ncrash-1`);
    await runCrew(options);
    expect(await stored()).toMatchObject({ status: "succeeded", metadata: { recoveries: 1 } });
    await expect(readFile(crashPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a crash receipt that names no unfinished run", async () => {
    const { options, stored, crashPath } = await interruptedRun({});
    await writeFile(crashPath, "gone\ncrash-1");
    await runCrew(options);
    expect((await stored())?.metadata?.recoveries).toBeUndefined();
    await expect(readFile(crashPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("names the first unfinished stage once when restarted after the hours cap", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const config = await testConfig(root);
    const options = { config, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const late = { ...options, now: () => new Date("2026-12-20T14:00:00.000Z") };
    const hoursLines = async () => (await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).split("\n").filter((line) => line.includes("hours cap"));
    await runCrew(late);
    expect(await hoursLines()).toEqual([]);

    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const finished = await store.list();
    const controller = new DurableRunController({ runtime: createOmega({ agents: [], providers: [] }).runtime, store });
    for (const source of finished.slice(0, 2)) {
      const copy = await controller.submit(source.agent, source.input, { metadata: { ...source.metadata, item: "item-2" } });
      await store.update(copy.id, { status: "succeeded", output: source.output });
    }
    await runCrew({ ...late, config: { ...config, maxFiles: 3 } });
    const lines = await hoursLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("stopped: hours cap reached before sabotage of item-2");
  });

  it("marks a second interrupted recovery failed instead of crash-looping the same attempt", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const target = await initTarget(root);
    const sourceTool = tool({ name: "test_work", description: "test", inputSchema: { handoff: "string" }, execute: () => ({ tests: "done", note: "done" }) });
    const sourceAgent = agent({ id: "night-shift-test", name: "Night Shift test", instructions: "test", model: "scripted", tools: [sourceTool] });
    const app = createOmega({ agents: [sourceAgent], providers: [functionModel({ id: "scripted", respond: () => ({ content: "{}" }) })] });
    const controller = new DurableRunController({ runtime: app.runtime, store });
    const record = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [], attempt: 1 }) }, { metadata: { item: "item-1", stage: "test", attempt: 1, recoveries: 1 } });
    await controller.claim(record.id);
    await writeFile(join(stateDir, "last-crash"), record.id);
    await runCrew({ config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0], now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await store.list();
    expect(records.find((entry) => entry.id === record.id)).toMatchObject({ status: "failed", error: "crashed the crew twice", metadata: { recoveries: 2 } });
    await expect(readFile(join(stateDir, "last-crash"), "utf8")).rejects.toThrow();
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain(`failed ${record.id}: crashed the crew twice`);
    expect(records.find((entry) => entry.metadata?.stage === "test" && entry.metadata?.attempt === 2)?.status).toBe("succeeded");
  });

  it("converts a recovered succeeded-but-invalid tool result into a failed retry", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const target = await initTarget(root);
    const sourceTool = tool({ name: "scout_work", description: "Scout", inputSchema: { handoff: "string" }, execute: () => ({ file: "placeholder.ts", note: "scout" }) });
    const sourceAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "Scout", model: "scripted", tools: [sourceTool] });
    const provider = functionModel({ id: "scripted", respond: (request: ModelRequest) => {
      const result = [...request.messages].reverse().find((message) => message.role === "tool");
      if (result) return { content: typeof result.content === "string" ? result.content : JSON.stringify(result.content) };
      return { content: "", toolCalls: [{ id: "recovery-scout", name: request.tools[0]!.name, arguments: { handoff: request.messages.at(-1)!.content as string } }] };
    } });
    const app = createOmega({ agents: [sourceAgent], providers: [provider] });
    const controller = new DurableRunController({ runtime: app.runtime, store });
    const run = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout", attempt: 1 } });
    await controller.claim(run.id);
    await runCrew({ config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0], failStage: { item: "item-1", stage: "scout", times: 1 }, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await store.list();
    expect(records.find((record) => record.id === run.id)).toMatchObject({ status: "failed", error: "stage did not return exactly one successful tool result" });
    expect(records.find((record) => record.metadata?.stage === "scout" && record.metadata?.attempt === 2)?.status).toBe("succeeded");
  });

  it("cleans a paused series-one retry back to the last succeeded stage sha", async () => {
    const root = await tempDir();
    const target = await initTarget(root);
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    await mkdir(join(target, "src"), { recursive: true });
    await writeFile(join(target, "src", "checkpoint.ts"), "checkpoint\n");
    await execFile("git", ["-C", target, "add", "src/checkpoint.ts"]);
    await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "checkpoint"]);
    const sha = (await execFile("git", ["-C", target, "rev-parse", "HEAD"])).stdout.trim();
    const sourceTool = tool({ name: "test_work", description: "test", inputSchema: { handoff: "string" }, execute: () => ({ tests: "done", note: "done" }) });
    const sourceAgent = agent({ id: "night-shift-test", name: "Night Shift test", instructions: "test", model: "scripted", tools: [sourceTool] });
    const scoutTool = tool({ name: "scout_work", description: "scout", inputSchema: { handoff: "string" }, execute: () => ({ file: "checkpoint.ts", sha, note: "checkpoint" }) });
    const scoutAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "scout", model: "scripted", tools: [scoutTool] });
    const controller = new DurableRunController({ runtime: createOmega({ agents: [sourceAgent, scoutAgent], providers: [functionModel({ id: "scripted", respond: () => ({ content: "{}" }) })] }).runtime, store });
    const scout = await controller.submit(scoutAgent.spec, { input: JSON.stringify({ item: "item-1", file: "checkpoint.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout", attempt: 1, series: 0 } });
    await store.update(scout.id, { status: "succeeded", output: { content: "{}", toolResults: [{ ok: true, content: JSON.stringify({ file: "checkpoint.ts", sha, note: "checkpoint" }) }] } as unknown as DurableRunRecord["output"] });
    const run = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "checkpoint.ts", previous: [], attempt: 3 }) }, { metadata: { item: "item-1", stage: "test", attempt: 3, series: 0 } });
    await store.update(run.id, { status: "failed", error: "same error", endedAt: "2026-12-20T11:45:00.000Z", metadata: { item: "item-1", stage: "test", attempt: 3, series: 0, gaveUp: true, pausedRetry: true, pauseStartedAt: "2026-12-20T11:45:00.000Z" } });
    let prepares = 0;
    const gitDependencies = {
      ...defaultGitDependencies,
      exec: async (command: string, args: string[], cwd: string) => command === "lsof"
        ? Promise.reject(Object.assign(new Error("none"), { code: 1 }))
        : defaultGitDependencies.exec(command, args, cwd),
      prepared: async (_branch: string, preparedSha: string) => {
        prepares += 1;
        if (prepares < 3) await writeFile(join(target, "src", "checkpoint.ts"), "half edit\n");
        else {
          expect(preparedSha).toBe((await execFile("git", ["-C", target, "rev-parse", "--short", sha])).stdout.trim());
          expect(await readFile(join(target, "src", "checkpoint.ts"), "utf8")).toBe("checkpoint\n");
        }
      },
    };
    await runCrew({ config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, pauseMs: 0, retryDelaysMs: [0, 0], gitDependencies, now: () => new Date("2026-12-20T12:00:00.000Z") });
    expect(prepares).toBeGreaterThanOrEqual(3);
    expect((await store.list()).find((record) => record.metadata?.stage === "test" && record.metadata?.series === 1)?.status).toBe("succeeded");
  });

  it("waits the remaining backoff before retrying a persisted failed stage", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const target = await initTarget(root);
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const sourceTool = tool({ name: "scout_work", description: "Scout", inputSchema: { handoff: "string" }, execute: () => ({ file: "x.ts", note: "scout" }) });
    const sourceAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "Scout", model: "scripted", tools: [sourceTool] });
    const app = createOmega({ agents: [sourceAgent], providers: [functionModel({ id: "scripted", respond: () => ({ content: "{}" }) })] });
    const controller = new DurableRunController({ runtime: app.runtime, store });
    const run = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout", attempt: 1 } });
    await store.update(run.id, { status: "failed", error: "retry me", endedAt: "2026-12-20T12:00:00.050Z" });
    await runCrew({ config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [100, 0], now: () => new Date("2026-12-20T12:00:00.000Z") });
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain("waiting 1s more before attempt 2/3");
  });

  it("stops before a retry when the hours cap would be reached", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const target = await initTarget(root);
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const sourceTool = tool({ name: "scout_work", description: "Scout", inputSchema: { handoff: "string" }, execute: () => ({ file: "x.ts", note: "scout" }) });
    const sourceAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "Scout", model: "scripted", tools: [sourceTool] });
    const model = functionModel({ id: "scripted", respond: () => ({ content: "{}" }) });
    const app = createOmega({ agents: [sourceAgent], providers: [model] });
    const controller = new DurableRunController({ runtime: app.runtime, store });
    const run = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout", attempt: 1 } });
    await store.update(run.id, { status: "failed", error: "retry me", endedAt: "2026-12-20T12:00:00.500Z" });
    await writeFile(join(stateDir, "start-time"), "2026-12-20T12:00:00.000Z");
    await runCrew({ config: { ...baseConfig, targetRepoPath: target, hours: 0.0002 }, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.500Z") });
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain("stopped: hours cap reached before attempt 2/3 of scout");
    expect(await store.list()).toHaveLength(1);
  });

  it("logs the stage and item when the hours cap stops the stage loop", async () => {
    const root = await tempDir();
    const target = await initTarget(root);
    const stateDir = join(root, "runs/state");
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "start-time"), "2026-12-20T12:00:00.000Z");
    let calls = 0;
    const now = () => new Date(Date.parse("2026-12-20T12:00:00.000Z") + (calls++ >= 7 ? 60 * 60 * 1000 : 0));
    await runCrew({ config: { ...baseConfig, targetRepoPath: target, hours: 0.5 }, runsDir: join(root, "runs"), stateDir, delayMs: 0, now });
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain("stopped: hours cap reached before test of item-1");
    expect((await new FileDurableRunStore(join(stateDir, "runs.json")).list()).map((record) => record.metadata?.stage)).toEqual(["scout"]);
  });

  it("recovers a stage left running and completes the item", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const staleTool = tool({ name: "scout_work", description: "Scout", inputSchema: { handoff: "string" }, execute: () => ({ file: "placeholder.ts", note: "scout" }) });
    const staleAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "Scout", model: "scripted", tools: [staleTool] });
    const model = functionModel({ id: "scripted", respond: (request: ModelRequest) => {
      const result = [...request.messages].reverse().find((message) => message.role === "tool");
      if (result) return { content: typeof result.content === "string" ? result.content : JSON.stringify(result.content) };
      return { content: "", toolCalls: [{ id: "resume-scout", name: request.tools[0]!.name, arguments: { handoff: request.messages.at(-1)!.content as string } }] };
    } });
    const app = createOmega({ agents: [staleAgent], providers: [model] });
    const controller = new DurableRunController({ runtime: app.runtime, store });
    const run = await controller.submit(staleAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout" } });
    expect((await controller.claim(run.id)).status).toBe("running");

    const target = await initTarget(root);
    await runCrew({ config: { ...baseConfig, targetRepoPath: target }, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await store.list();
    expect(records).toHaveLength(7);
    expect(records.every((record) => record.status === "succeeded")).toBe(true);
    expect(JSON.parse(records[0]!.output!.content as string)).toMatchObject({ file: "placeholder.ts" });
  });

  it("retries a stage twice and then succeeds", async () => {
    const root = await tempDir();
    const options = {
      config: { ...baseConfig, targetRepoPath: await initTarget(root) }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"),
      delayMs: 0, retryDelaysMs: [1, 1] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z"), failStage: { item: "item-1", stage: "test" as const, times: 2 },
    };
    await runCrew(options);
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    const attempts = records.filter((record) => record.metadata?.stage === "test");
    expect(attempts.map((record) => [record.metadata?.attempt, record.status])).toEqual([[1, "failed"], [2, "failed"], [3, "succeeded"]]);
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain("attempt 2/3 of test failed: injected stage failure; attempt 3/3 in 1s");
  });

  it("skips a same-failure pause when it would cross the hours cap", () => {
    expect(pauseFitsHours(500, 900_000, 720)).toBe(false);
    expect(pauseFitsHours(500, 100, 720)).toBe(true);
  });

  it("pauses after consecutive same-error give-ups and retries the same item series once", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    await runCrew({ config: { ...baseConfig, targetRepoPath: await initTarget(root), maxFiles: 2 }, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0], pauseMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z"), failStage: { item: "*", stage: "test", times: 3 } });
    const records = await new FileDurableRunStore(join(stateDir, "runs.json")).list();
    expect(records.filter((record) => record.metadata?.item === "item-2" && record.metadata?.stage === "test").map((record) => [record.metadata?.series ?? 0, record.metadata?.attempt, record.status])).toEqual([[0, 1, "failed"], [0, 2, "failed"], [0, 3, "failed"], [1, 1, "succeeded"]]);
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain("pausing 15 min: same failure twice (injected stage failure)");
  });

  it("stops before the give-up pause when it would exceed the hours cap", async () => {
    const root = await tempDir();
    const runsDir = join(root, "runs");
    await runCrew({
      config: { ...baseConfig, targetRepoPath: await initTarget(root), maxFiles: 3, hours: 0.01 },
      runsDir, stateDir: join(runsDir, "state"), delayMs: 0, retryDelaysMs: [0, 0], pauseMs: 900_000,
      now: () => new Date("2026-12-20T12:00:00.000Z"), failStage: { item: "*", stage: "test", times: 3 },
    });
    const timeline = await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8");
    expect(timeline).toContain("stopped: hours cap reached before same-failure pause");
    expect(timeline).not.toContain("pausing 15 min");
    expect(timeline.split("\n").filter((line) => line.includes("hours cap"))).toHaveLength(1);
    const records = await new FileDurableRunStore(join(runsDir, "state/runs.json")).list();
    expect(new Set(records.map((record) => record.metadata?.item))).toEqual(new Set(["item-1", "item-2"]));
    expect(records.filter((record) => record.metadata?.item === "item-2" && record.metadata?.stage === "test")).toHaveLength(3);
  });

  it("does not pause or give up budget-stopped items", async () => {
    const root = await tempDir();
    await runCrew({ config: { ...baseConfig, targetRepoPath: await initTarget(root), maxFiles: 2, budgetUsd: 0.02, maxCallUsd: 0.01 }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, stageCostUsd: 0.02, retryDelaysMs: [0, 0], pauseMs: 900_000, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    expect(records.filter((record) => record.metadata?.stage !== "report").every((record) => !record.metadata?.gaveUp)).toBe(true);
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).not.toContain("pausing 15 min");
  });

  it("runs the report when a failed attempt pushes spend over budget", async () => {
    const root = await tempDir();
    const options = {
      config: { ...baseConfig, targetRepoPath: await initTarget(root), budgetUsd: 0.04 },
      runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, stageCostUsd: 0.03,
      retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z"),
      failStage: { item: "item-1", stage: "test" as const, times: 1 },
    };
    await runCrew(options);
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    const report = records.find((record) => record.metadata?.item === "item-1" && record.metadata?.stage === "report");
    expect(report?.status).toBe("succeeded");
    expect(JSON.parse(report!.input.input as string)).toMatchObject({ stopped: "budget" });
    expect(records.some((record) => record.metadata?.stage === "sabotage")).toBe(false);
  });

  it("logs a failed stage and continues with the next item", async () => {
    const root = await tempDir();
    const options = {
      config: { ...baseConfig, targetRepoPath: await initTarget(root), maxFiles: 2 }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"),
      delayMs: 0, retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z"), failStage: { item: "item-1", stage: "test" as const },
    };
    await runCrew(options);
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const records = await store.list();
    expect(records.filter((record) => record.metadata?.item === "item-1" && record.metadata?.stage === "test").map((record) => [record.metadata?.attempt, record.status])).toEqual([[1, "failed"], [2, "failed"], [3, "failed"]]);
    expect(records.filter((record) => record.metadata?.item === "item-2" && record.status === "succeeded")).toHaveLength(7);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log).toContain("attempt 1/3 of test failed: injected stage failure; attempt 2/3 in 0s");
    expect(log).toContain("attempt 2/3 of test failed: injected stage failure; attempt 3/3 in 0s");
    expect(log).toContain("gave up item-1 at test after 3/3 attempts: injected stage failure");
    const before = log;
    await runCrew(options);
    const after = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(after).toContain(before);
    expect(after.trim().split("\n")).toHaveLength(before.trim().split("\n").length + 4);
    expect(after).toContain(" | crew | resume |");
  });

  it("restarts after attempt one failed during backoff and runs attempt two exactly once", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    const target = await initTarget(root);
    await writeFile(join(root, "nightshift.yml"), [
      `targetRepoPath: ${target}`, "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 1", "budgetUsd: 5", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "",
    ].join("\n"));
    const first = spawnCrew(root, 0, 0, { item: "item-1", stage: "test", times: 1 }, [2_000, 300_000]);
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const records = await store.list();
      if (records.some((record) => record.metadata?.stage === "test" && record.metadata?.attempt === 1 && record.status === "failed")) break;
      if (first.child.exitCode !== null || first.child.signalCode !== null) throw new Error(`Crew exited early: ${first.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const failedAt = (await store.list()).find((record) => record.metadata?.stage === "test" && record.metadata?.attempt === 1);
    expect(failedAt?.status).toBe("failed");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const killed = once(first.child, "close");
    expect(first.child.kill("SIGKILL")).toBe(true);
    expect(await killed).toMatchObject([null, "SIGKILL"]);
    const restarted = spawnCrew(root, 0, 0, { item: "item-1", stage: "test", times: 1 }, [2_000, 300_000]);
    const [code, signal] = await once(restarted.child, "close") as [number | null, NodeJS.Signals | null];
    expect({ code, signal, output: restarted.output() }).toMatchObject({ code: 0, signal: null });
    expect(restarted.output()).toContain("test attempt 2");
    const attempts = (await store.list()).filter((record) => record.metadata?.item === "item-1" && record.metadata?.stage === "test");
    expect(attempts.map((record) => [record.metadata?.attempt, record.status])).toEqual([[1, "failed"], [2, "succeeded"]]);
  }, 45_000);

  it("replays an interrupted stage's tool after SIGKILL without repeating finished stages", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    const target = await initTarget(root);
    await writeFile(join(root, "nightshift.yml"), [
      `targetRepoPath: ${join(root, "target")}`, "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 1", "budgetUsd: 5", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "",
    ].join("\n"));
    const first = spawnCrew(root, 1_500);
    await waitForInterruptedStage(root, first);
    const firstExit = once(first.child, "close");
    expect(first.child.kill("SIGKILL")).toBe(true);
    const [firstCode, firstSignal] = await firstExit as [number | null, NodeJS.Signals | null];
    expect(firstCode).toBeNull();
    expect(firstSignal).toBe("SIGKILL");

    await writeFile(join(target, "tracked.txt"), "changed during interrupted stage\n");
    await mkdir(join(target, "test"), { recursive: true });
    await writeFile(join(target, "test", "untracked.test.ts"), "remove me\n");
    await writeFile(join(target, ".git/index.lock"), "stale");
    const restarted = spawnCrew(root, 1_500);
    const [code, signal] = await once(restarted.child, "close") as [number | null, NodeJS.Signals | null];
    expect({ code, signal, output: restarted.output() }).toMatchObject({ code: 0, signal: null });
    expect(restarted.output()).toContain("done-skipped");
    expect(restarted.output()).toContain("resumed");
    expect(await readFile(join(target, "tracked.txt"), "utf8")).toBe("original\n");
    await expect(readFile(join(target, "test", "untracked.test.ts"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(target, ".git/index.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    expect(records, JSON.stringify(records.map((record) => ({ stage: record.metadata?.stage, status: record.status, error: record.error, content: record.output?.content })))).toHaveLength(7);
    expect(records.every((record) => record.status === "succeeded")).toBe(true);
    expect(records.some((record) => record.status === "failed")).toBe(false);
    expect(records.every((record) => record.metadata?.recoveries === undefined)).toBe(true);
    await expect(readFile(join(root, "runs/state/last-crash"), "utf8")).rejects.toThrow();
    const started = new Date(await readFile(join(root, "runs/state/start-time"), "utf8"));
    const dateDir = [started.getFullYear(), String(started.getMonth() + 1).padStart(2, "0"), String(started.getDate()).padStart(2, "0")].join("-");
    const log = await readFile(join(root, "runs", dateDir, "timeline.log"), "utf8");
    for (const stage of ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"]) {
      expect(log.split("\n").filter((line) => line.includes(`handoff item-1: ${stage} complete`)), `missing completion for ${stage}: ${log}`).toHaveLength(1);
    }
    expect(log).toContain("removed stale .git/index.lock");
    expect(log).toContain("restored interrupted work: item-1/sabotage");
  }, 45_000);

  it("stops over budget after sabotage, runs only the report, and does not resume completed work", async () => {
    const root = await tempDir();
    const config = { ...baseConfig, targetRepoPath: await initTarget(root), budgetUsd: 0.05, maxFiles: 2 };
    const options = { config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, stageCostUsd: 0.02, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const records = await store.list();
    expect(records.map((record) => record.metadata?.stage)).toEqual(["scout", "test", "sabotage", "report"]);
    expect(JSON.parse(records[3]!.input.input as string)).toMatchObject({ stopped: "budget" });
    const logPath = join(root, "runs/2026-12-20/timeline.log");
    const log = await readFile(logPath, "utf8");
    expect(log.split("\n").filter((line) => line.includes(" | crew | budget |"))).toHaveLength(1);
    expect(log).toContain("stopped: budget ($0.06 of $0.05)");
    expect((await readFile(join(root, "runs/state/spend.jsonl"), "utf8")).trim().split("\n")).toHaveLength(3);
    expect(log).toContain("handoff item-1: sabotage complete; cost $0.02, total $0.06");
    expect(records.filter((record) => record.status === "succeeded").map((record) => record.metadata?.stage)).toEqual(["scout", "test", "sabotage", "report"]);
    await runCrew(options);
    const after = await store.list();
    expect(after).toEqual(records);
    const restartedLog = await readFile(logPath, "utf8");
    expect(restartedLog.split("\n").filter((line) => line.includes(" | crew | budget |"))).toHaveLength(2);
  });

  it("persists killed tool spend and includes it when enforcing the restarted budget", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    const target = await initTarget(root);
    await writeFile(join(root, "nightshift.yml"), [
      `targetRepoPath: ${target}`, "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 2", "budgetUsd: 0.05", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "",
    ].join("\n"));
    const first = spawnCrew(root, 1_500, 0.02);
    const spendPath = join(root, "runs/state/spend.jsonl");
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const lines = (await readFile(spendPath, "utf8").catch(() => "")).trim().split("\n");
      const records = await store.list();
      if (lines.length >= 2 && records.some((record) => record.metadata?.stage === "test" && record.status === "running")) break;
      if (first.child.exitCode !== null || first.child.signalCode !== null) throw new Error(`Crew exited early: ${first.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect((await readFile(spendPath, "utf8")).trim().split("\n")).toHaveLength(2);
    const firstExit = once(first.child, "close");
    expect(first.child.kill("SIGKILL")).toBe(true);
    expect(await firstExit).toMatchObject([null, "SIGKILL"]);

    const restarted = spawnCrew(root, 1_500, 0.02);
    const [code, signal] = await once(restarted.child, "close") as [number | null, NodeJS.Signals | null];
    expect({ code, signal, output: restarted.output() }).toMatchObject({ code: 0, signal: null });
    const lines = (await readFile(spendPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { item: string; stage: string; usd: number });
    expect(lines.filter((line) => line.item === "item-1" && line.stage === "test")).toHaveLength(2);
    expect(await nightSpentUsd(join(root, "runs/state"))).toBe(0.06);
    const records = await store.list();
    expect(records.map((record) => record.metadata?.stage)).toEqual(["scout", "test", "report"]);
    expect(JSON.parse(records[2]!.input.input as string)).toMatchObject({ stopped: "budget" });
    const started = new Date(await readFile(join(root, "runs/state/start-time"), "utf8"));
    const dateDir = [started.getFullYear(), String(started.getMonth() + 1).padStart(2, "0"), String(started.getDate()).padStart(2, "0")].join("-");
    expect(await readFile(join(root, "runs", dateDir, "timeline.log"), "utf8")).toContain("stopped: budget ($0.06 of $0.05)");
  }, 45_000);

  it.each([
    { demo: false, model: "google:gemini-2.5-flash", minutes: 31, commits: 2 },
    { demo: true, model: "google:gemini-2.5-flash", minutes: 31, commits: 0 },
    { demo: false, model: "scripted", minutes: 31, commits: 0 },
    { demo: false, model: "google:gemini-2.5-flash", minutes: 29, commits: 1 },
  ])("publishes the run log after 30 minutes, and a push failure does not stop the crew (demo: $demo, $model, $minutes min)", async ({ demo, model, minutes, commits }) => {
    const root = await tempDir();
    vi.stubEnv("GEMINI_API_KEY", "dummy-key");
    const stateDir = join(root, "runs/state");
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "start-time"), "2026-12-20T12:00:00.000Z");
    const calls: string[] = [];
    const gitDependencies = {
      ...defaultGitDependencies,
      exec: async (command: string, args: string[], cwd: string) => {
        if (cwd !== root) return defaultGitDependencies.exec(command, args, cwd);
        calls.push(args[0]!);
        if (args[0] === "push") throw new Error("push rejected");
        if (args[0] === "log") return "runs/2026-12-20/timeline.log";
        return args[0] === "branch" ? "main" : "M runs";
      },
    };
    // Over budget from the start: only the local report runs, so nothing is sent to the paid model.
    await runCrew({ config: { ...baseConfig, targetRepoPath: await initTarget(root), model, budgetUsd: 0.05, maxCallUsd: 0.1 }, runsDir: join(root, "runs"), stateDir, delayMs: 0, demo, gitDependencies, now: () => new Date(`2026-12-20T12:${minutes}:00.000Z`) });
    expect(calls.filter((call) => call === "commit")).toHaveLength(commits);
    expect(calls.filter((call) => call === "push")).toHaveLength(commits);
    const [report] = await new FileDurableRunStore(join(stateDir, "runs.json")).list();
    expect(report?.status).toBe("succeeded");
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log.includes("run log not published: push rejected")).toBe(commits > 0);
  });

  it("runs only a local report when a fresh night starts over budget", async () => {
    const root = await tempDir();
    await runCrew({ config: { ...baseConfig, targetRepoPath: await initTarget(root), budgetUsd: 0.05, maxCallUsd: 0.1 }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    expect(records.map((record) => record.metadata?.stage)).toEqual(["report"]);
    expect(records[0]?.agent).toMatchObject({ id: "night-shift-report-local", model: "local-report" });
    expect(JSON.parse(records[0]!.input.input as string)).toMatchObject({ stopped: "budget" });
  });

  it("cancels interrupted work at startup and runs only a local template report after an old kill", async () => {
    const root = await tempDir();
    const target = await initTarget(root);
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const stageTool = tool({ name: "test_work", description: "test", inputSchema: { handoff: "string" }, execute: () => ({ tests: "done", note: "done" }) });
    const stageAgent = agent({ id: "night-shift-test", name: "Night Shift test", instructions: "test", model: "scripted", tools: [stageTool] });
    const controller = new DurableRunController({ runtime: createOmega({ agents: [stageAgent], providers: [functionModel({ id: "scripted", respond: () => ({ content: "{}" }) })] }).runtime, store });
    const running = await controller.submit(stageAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "test", attempt: 1 } });
    await controller.claim(running.id);
    await writeFile(join(stateDir, "start-time"), "2026-12-20T12:00:00.000Z");
    await writeFile(join(stateDir, "spend.jsonl"), JSON.stringify({ at: "2026-12-20", source: "tool", item: "item-1", stage: "test", usd: 0.6 }) + "\n");
    await runCrew({ config: { ...baseConfig, targetRepoPath: target, budgetUsd: 0.5, maxCallUsd: 0.1 }, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:02:00.000Z") });
    const records = await store.list();
    const cancelled = records.find((record) => record.id === running.id);
    expect(cancelled).toMatchObject({ status: "cancelled" });
    expect(cancelled?.checkpoints.at(-1)?.reason).toBe("stopped: budget");
    const report = records.find((record) => record.metadata?.stage === "report");
    expect(report?.status).toBe("succeeded");
    expect(report?.agent).toMatchObject({ id: "night-shift-report-local", model: "local-report" });
    expect(JSON.parse(report!.input.input as string)).toMatchObject({ stopped: "budget" });
  });

  it("moves a configured-model report to the local agent after budget is exceeded", async () => {
    const root = await tempDir();
    const target = await initTarget(root);
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const modelId = "google:gemini-2.5-flash";
    const reportTool = tool({ name: "report_work", description: "report", inputSchema: { handoff: "string" }, execute: () => ({ report: "done", note: "done" }) });
    const reportAgent = agent({ id: "night-shift-report", name: "Night Shift report", instructions: "report", model: modelId, tools: [reportTool] });
    const seedProvider = functionModel({ id: modelId, respond: (request: ModelRequest) => {
      const result = [...request.messages].reverse().find((message) => message.role === "tool");
      if (result) return { content: typeof result.content === "string" ? result.content : JSON.stringify(result.content) };
      return { content: "", toolCalls: [{ id: "report-call", name: request.tools[0]!.name, arguments: { handoff: request.messages.at(-1)!.content as string } }] };
    } });
    const controller = new DurableRunController({ runtime: createOmega({ agents: [reportAgent], providers: [seedProvider] }).runtime, store });
    const pending = await controller.submit(reportAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [], stopped: "budget" }) }, { metadata: { item: "item-1", stage: "report", attempt: 1 } });
    await controller.claim(pending.id);
    await writeFile(join(stateDir, "start-time"), "2026-12-20T12:00:00.000Z");
    await writeFile(join(stateDir, "spend.jsonl"), JSON.stringify({ at: "2026-12-20", source: "tool", item: "item-1", stage: "test", usd: 0.6 }) + "\n");
    await runCrew({ config: { ...baseConfig, targetRepoPath: target, model: modelId, budgetUsd: 0.5, maxCallUsd: 0.1 }, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:02:00.000Z") });
    const records = await store.list();
    const original = records.find((record) => record.id === pending.id);
    expect(original?.status).toBe("cancelled");
    expect(original?.checkpoints.at(-1)?.reason).toBe("stopped: budget (report moved to the local template (no model))");
    const reports = records.filter((record) => record.id !== pending.id && record.metadata?.stage === "report");
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ status: "succeeded", agent: { id: "night-shift-report-local", model: "local-report" }, metadata: { attempt: 2, reportModel: "local-report" } });
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain(`handoff item-1: report complete; report written by the local template (no model) (budget stop), not ${modelId}; cost $0.00, total $0.60`);
  });

  it("treats a per-call cap refusal under budget as a failed attempt and moves to the next item", async () => {
    const root = await tempDir();
    const modelId = "google:gemini-2.5-flash";
    // The per-call cap is far below one request's input cost, so Omega refuses before anything is sent.
    const options = { config: { ...baseConfig, targetRepoPath: await initTarget(root), model: modelId, maxFiles: 2, budgetUsd: 1, maxCallUsd: 1e-9 }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, pauseMs: 0, retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const store = new FileDurableRunStore(join(options.stateDir, "runs.json"));
    const records = await store.list();
    expect(records.filter((record) => record.metadata?.item === "item-1").map((record) => [record.metadata?.stage, record.metadata?.attempt, record.status])).toEqual([1, 2, 3].map((attempt) => ["scout", attempt, "failed"]));
    expect(records.some((record) => record.metadata?.item === "item-2")).toBe(true);
    expect(records.every((record) => record.metadata?.stage === "scout" && record.error?.startsWith("call refused by the per-call cap ("))).toBe(true);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log).toContain("gave up item-1 at scout after 3/3 attempts: call refused by the per-call cap (");
    expect(log).not.toContain("stopped: budget");
    await runCrew(options);
    expect(await store.list()).toEqual(records);
  });

  it("gives up a report refused by the per-call cap without running it locally, and never sleeps delayMs on a paid model", async () => {
    vi.stubEnv("GEMINI_API_KEY", "dummy-key");
    paidStub.provider = {
      id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
      generate: async (request: ModelRequest) => {
        const name = request.tools[0]!.name;
        if (name === "report_work") throw new OmegaSpendBudgetExceededError({ status: "block", dimension: "usd", reason: "refused here" });
        const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
        const result = [...request.messages].reverse().find((message) => message.role === "tool");
        if (result) return { content: String(result.content), usage };
        return { content: "", usage, toolCalls: [{ id: `call-${name}`, name, arguments: { handoff: request.messages.at(-1)!.content as string } }] };
      },
    } as ModelProvider;
    const options = await paidOptions();
    await runCrew({ ...options, config: { ...options.config, maxFiles: 1 }, delayMs: 3_600_000 });
    const records = await new FileDurableRunStore(join(options.stateDir, "runs.json")).list();
    const reports = records.filter((record) => record.metadata?.stage === "report");
    expect(reports.map((record) => [record.metadata?.attempt, record.status, record.agent.model, record.error])).toEqual([1, 2, 3].map((attempt) => [attempt, "failed", "google:gemini-2.5-flash", "call refused by the per-call cap (refused here)"]));
    expect(await readFile(join(options.runsDir, "2026-12-20/timeline.log"), "utf8")).toContain("gave up item-1 at report after 3/3 attempts: call refused by the per-call cap (refused here)");
  });

  it("resubmits a budget-stopped report locally even when spend is under budget", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const config = await testConfig(root);
    const options = { config, runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const report = (await store.list()).find((record) => record.metadata?.stage === "report")!;
    await store.update(report.id, { status: "failed", error: "stopped: budget (refused)" });
    await runCrew(options);
    const reports = (await store.list()).filter((record) => record.metadata?.stage === "report");
    expect(reports.map((record) => [record.metadata?.attempt, record.status, record.agent.model, record.metadata?.reportModel])).toEqual([[1, "failed", "scripted", undefined], [2, "succeeded", "local-report", "local-report"]]);
  });

  const paidModel = "google:gemini-2.5-flash";
  function refusingProvider(dimension: "usd" | "capability") {
    const stub = { calls: 0 };
    vi.stubEnv("GEMINI_API_KEY", "dummy-key");
    paidStub.provider = {
      id: paidModel, supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
      generate: async () => { stub.calls += 1; throw new OmegaSpendBudgetExceededError({ status: "block", dimension, reason: "refused here" }); },
    } as ModelProvider;
    return stub;
  }

  async function paidOptions() {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    return {
      config: { ...baseConfig, targetRepoPath: await initTarget(root), model: paidModel, maxFiles: 2 },
      runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z"),
    };
  }

  it.each(["stage loop", "startup recovery"])("rejects with a configuration error from the %s without retrying", async (path) => {
    const stub = refusingProvider("capability");
    const options = await paidOptions();
    const store = new FileDurableRunStore(join(options.stateDir, "runs.json"));
    if (path === "startup recovery") {
      const sourceTool = tool({ name: "scout_work", description: "Scout", inputSchema: { handoff: "string" }, execute: () => ({ file: "x.ts", note: "scout" }) });
      const sourceAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "Scout", model: paidModel, tools: [sourceTool] });
      const controller = new DurableRunController({ runtime: createOmega({ agents: [], providers: [] }).runtime, store });
      const run = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout", attempt: 1, series: 0 } });
      await controller.claim(run.id);
    }
    await expect(runCrew(options)).rejects.toBeInstanceOf(ConfigLoadError);
    expect(stub.calls).toBe(1);
    const records = await store.list();
    expect(records.map((record) => [record.metadata?.item, record.metadata?.stage, record.metadata?.attempt, record.status])).toEqual([["item-1", "scout", 1, "failed"]]);
    expect(records[0]?.metadata?.gaveUp).toBeUndefined();
    expect(records[0]?.metadata?.pausedRetry).toBeUndefined();
    await expect(readFile(join(options.stateDir, "crew.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("logs no budget line when Omega refuses under budget", async () => {
    refusingProvider("usd");
    const options = { ...await paidOptions(), pauseMs: 0 };
    const budgetLines = async () => (await readFile(join(options.runsDir, "2026-12-20/timeline.log"), "utf8")).split("\n").filter((line) => line.includes(" | crew | budget |")).map((line) => line.split(" | ").at(-1));
    await runCrew(options);
    expect(await budgetLines()).toEqual([]);
    const [first] = await new FileDurableRunStore(join(options.stateDir, "runs.json")).list();
    expect(first?.error).toBe("call refused by the per-call cap (refused here)");
    await runCrew(options);
    expect(await budgetLines()).toEqual([]);
  });

  it("writes one spend line for each paid request across all seven stages", async () => {
    vi.stubEnv("GEMINI_API_KEY", "dummy-key");
    const requests: { item: string; stage: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { messages: { role: string; content: string }[]; tools: { function: { name: string } }[] };
      const handoff = body.messages.filter((message) => message.role === "user").at(-1)!.content;
      const name = body.tools[0]!.function.name;
      requests.push({ item: (JSON.parse(handoff) as { item: string }).item, stage: name.replace("_work", "") });
      const result = body.messages.filter((message) => message.role === "tool").at(-1);
      const delta = result ? { content: result.content } : { tool_calls: [{ index: 0, id: `call-${requests.length}`, type: "function", function: { name, arguments: JSON.stringify({ handoff }) } }] };
      const chunks = [
        { choices: [{ index: 0, delta, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: result ? "stop" : "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } },
      ];
      return new Response([...chunks.map((chunk) => JSON.stringify(chunk)), "[DONE]"].map((data) => `data: ${data}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }));
    const options = await paidOptions();
    await runCrew({ ...options, config: { ...options.config, maxFiles: 1 } });
    const records = await new FileDurableRunStore(join(options.stateDir, "runs.json")).list();
    const stages = ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"];
    expect(records.map((record) => [record.metadata?.stage, record.status])).toEqual(stages.map((stage) => [stage, "succeeded"]));
    const rows = (await readFile(join(options.stateDir, "spend.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { source: string; item: string; stage: string; usd: number });
    expect(requests.length).toBeGreaterThanOrEqual(stages.length);
    expect(rows.map(({ item, stage }) => ({ item, stage }))).toEqual(requests);
    expect(rows.every((row) => row.source === "model" && row.usd > 0)).toBe(true);
  });

  it("runs a report stopped for budget at attempt 3 locally without logging attempt 4/3", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const options = { config: await testConfig(root), runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const report = (await store.list()).find((record) => record.metadata?.stage === "report")!;
    await store.update(report.id, { status: "failed", error: "stopped: budget (refused)", metadata: { ...report.metadata, attempt: 3 } });
    await runCrew(options);
    const reports = (await store.list()).filter((record) => record.metadata?.stage === "report");
    expect(reports.map((record) => [record.metadata?.attempt, record.status, record.agent.model])).toEqual([[3, "failed", "scripted"], [4, "succeeded", "local-report"]]);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log).toContain("handoff item-1: report complete; report written by the local template (no model) (budget stop), not scripted; cost $0.00, total $0.00");
    expect(log).not.toMatch(/attempt [4-9]\/3/);
  });

  it.each([[1, [2, 3]], [3, [4]]])("gives up a local report that keeps failing after a budget stop at attempt %i", async (stoppedAt, localAttempts) => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const options = { config: await testConfig(root), runsDir: join(root, "runs"), stateDir, delayMs: 0, retryDelaysMs: [0, 0] as [number, number], now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const report = (await store.list()).find((record) => record.metadata?.stage === "report")!;
    await store.update(report.id, { status: "failed", error: "stopped: budget (refused)", metadata: { ...report.metadata, attempt: stoppedAt } });
    const failing = { ...options, failStage: { item: "item-1", stage: "report" as const } };
    await runCrew(failing);
    const records = await store.list();
    const local = records.filter((record) => record.metadata?.reportModel === "local-report");
    expect(local.map((record) => [record.metadata?.attempt, record.status])).toEqual(localAttempts.map((attempt) => [attempt, "failed"]));
    expect(local.at(-1)?.metadata?.gaveUp).toBe(true);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log).toContain("gave up item-1 at report after 3/3 attempts: injected stage failure");
    expect(log).not.toMatch(/attempt [4-9]\/3/);
    await runCrew(failing);
    expect(await store.list()).toEqual(records);
  });

  it("logs a run it cannot claim instead of crashing", async () => {
    const root = await tempDir();
    const stateDir = join(root, "runs/state");
    const store = new FileDurableRunStore(join(stateDir, "runs.json"));
    const config = await testConfig(root);
    const sourceAgent = agent({ id: "night-shift-scout", name: "Night Shift scout", instructions: "Scout", model: "scripted" });
    const controller = new DurableRunController({ runtime: createOmega({ agents: [], providers: [] }).runtime, store });
    // Two recoveries: the recovery worker leaves it running, so the stage loop meets a run it cannot claim.
    const run = await controller.submit(sourceAgent.spec, { input: JSON.stringify({ item: "item-1", file: "pending.ts", previous: [] }) }, { metadata: { item: "item-1", stage: "scout", attempt: 1, series: 0, recoveries: 2 } });
    await controller.claim(run.id);
    await runCrew({ config, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain(`could not claim ${run.id}`);
  });

  it("recovers an interrupted over-budget report immediately without starting another item", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    const target = await initTarget(root);
    await writeFile(join(root, "nightshift.yml"), [
      `targetRepoPath: ${target}`, "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 2", "budgetUsd: 0.05", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "",
    ].join("\n"));
    const first = spawnCrew(root, 1_500, 0.02);
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const records = await store.list();
      const completed = ["scout", "test", "sabotage"].every((stage) => records.some((run) => run.metadata?.item === "item-1" && run.metadata?.stage === stage && run.status === "succeeded"));
      if (completed && records.some((run) => run.metadata?.item === "item-1" && run.metadata?.stage === "report" && run.status === "running")) break;
      if (first.child.exitCode !== null || first.child.signalCode !== null) throw new Error(`Crew exited early: ${first.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const interrupted = await store.list();
    expect(interrupted.filter((run) => run.metadata?.stage === "report" && run.status === "running")).toHaveLength(1);
    expect(interrupted.filter((run) => run.status === "succeeded").map((run) => run.metadata?.stage)).toEqual(["scout", "test", "sabotage"]);
    const firstExit = once(first.child, "close");
    expect(first.child.kill("SIGKILL")).toBe(true);
    expect(await firstExit).toMatchObject([null, "SIGKILL"]);

    const restarted = spawnCrew(root, 1_500, 0.02);
    const [code, signal] = await once(restarted.child, "close") as [number | null, NodeJS.Signals | null];
    expect({ code, signal, output: restarted.output() }).toMatchObject({ code: 0, signal: null });
    const records = await store.list();
    const report = records.find((run) => run.metadata?.item === "item-1" && run.metadata?.stage === "report");
    expect(report?.status).toBe("succeeded");
    expect(report?.agent).toMatchObject({ id: "night-shift-report-local", model: "local-report" });
    expect(JSON.parse(report!.input.input as string)).toMatchObject({ stopped: "budget" });
    for (const stage of ["scout", "test", "sabotage"]) {
      expect(records.filter((run) => run.metadata?.item === "item-1" && run.metadata?.stage === stage)).toHaveLength(1);
    }
    expect(records.some((run) => run.metadata?.item === "item-1" && ["fix", "gate", "timeMachine"].includes(String(run.metadata?.stage)))).toBe(false);
    expect(records.some((run) => run.metadata?.item === "item-2")).toBe(false);
  }, 45_000);

  it("stays under budget and runs all seven stages without a budget line", async () => {
    const root = await tempDir();
    const config = { ...baseConfig, targetRepoPath: await initTarget(root), budgetUsd: 1 };
    await runCrew({ config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, stageCostUsd: 0.02, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    expect(records.map((record) => record.metadata?.stage)).toEqual(["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"]);
    expect(records.find((record) => record.metadata?.stage === "report")?.agent.model).toBe("scripted");
    expect(await nightSpentUsd(join(root, "runs/state"))).toBe(0.14);
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).not.toContain("stopped: budget");
  });

  it("reports unbuilt stages as not built, ends the night after one item, and repeats nothing", async () => {
    const root = await tempDir();
    const config = { ...await testConfig(root), maxFiles: 3 };
    const options = { config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runRealCrew(options);
    const store = new FileDurableRunStore(join(options.stateDir, "runs.json"));
    const records = await store.list();
    expect(records).toHaveLength(7);
    expect(records.every((record) => record.status === "succeeded")).toBe(true);
    expect(records.map((record): unknown => record.output?.toolResults?.[0]?.content)).toEqual(Array(7).fill({ status: "not built" }));
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    for (const stage of ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"]) {
      expect(log).toContain(` | ${stage} | ${stage} | - | - | - | - | - | ${stage}: not built`);
    }
    expect(log).toContain("no more files: scout not built");
    expect(log).not.toMatch(/complete|handoff|placeholder\.ts|pending\.ts|maxFiles/);
    const receipt = formatReceipt(buildReceipt(records));
    expect(receipt).toContain("resume receipt: done-skipped 0, not built 7, items with finished work 0, resumed 0");
    expect(receipt).toContain("time saved 0s");
    await runRealCrew(options);
    expect(await store.list()).toEqual(records);
  });

  it("never calls the paid model for an unbuilt stage", async () => {
    vi.stubEnv("GEMINI_API_KEY", "dummy-key");
    let calls = 0;
    paidStub.provider = {
      id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
      generate: async () => { calls += 1; return { content: "ok" }; },
    } as ModelProvider;
    const options = await paidOptions();
    await runRealCrew(options);
    expect(calls).toBe(0);
    await expect(readFile(join(options.stateDir, "spend.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
    const log = await readFile(join(options.runsDir, "2026-12-20/timeline.log"), "utf8");
    for (const stage of ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"]) {
      expect(log).toContain(` | ${stage} | ${stage} | - | - | - | - | - | ${stage}: not built`);
    }
  });

  it("ends the night when Scout has no more files, without the item's other stages", async () => {
    const root = await tempDir();
    let scouted = 0;
    const scout = async () => (scouted++ ? { status: "no more files" as const } : { file: "a.ts", note: "picked" });
    const config = { ...await testConfig(root), maxFiles: 5 };
    const options = { config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, stageWork: { ...stubStageWork, scout }, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const store = new FileDurableRunStore(join(options.stateDir, "runs.json"));
    const records = await store.list();
    expect(records.filter((record) => record.metadata?.item === "item-2").map((record) => record.metadata?.stage)).toEqual(["scout"]);
    expect(records).toHaveLength(8);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log.split("\n").filter((line) => line.includes("no more files"))).toHaveLength(1);
    expect(formatReceipt(buildReceipt(records))).toContain("resumed 0, pending 0,");
    await runCrew(options);
    expect(await store.list()).toEqual(records);
    expect(scouted).toBe(2);
  });

  it("stops at the hours cap instead of waiting past it for git fetch", async () => {
    const root = await tempDir();
    const waits: number[] = [];
    const gitDependencies = {
      ...defaultGitDependencies,
      sleep: async (ms: number) => { waits.push(ms); },
      exec: async (command: string, args: string[], cwd: string) => {
        if (args[0] === "fetch") throw new Error("network down");
        return defaultGitDependencies.exec(command, args, cwd);
      },
    };
    // 36 seconds: the 10s and 30s waits fit, the 60s one does not.
    await runCrew({ config: { ...await testConfig(root), hours: 0.01 }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, gitDependencies, now: () => new Date("2026-12-20T12:00:00.000Z") });
    expect(waits).toEqual([10_000, 30_000]);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log).toContain("git fetch failed: network down; retrying in 10s");
    expect(log).toContain("stopped: hours cap reached before scout of item-1");
    expect(log).not.toContain("maxFiles");
  });

  it("clears the crew repo's stale lock and publishes once more when a real run fails, keeping its error", async () => {
    const root = await tempDir();
    vi.stubEnv("GEMINI_API_KEY", "dummy-key");
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git/index.lock"), "");
    const calls: string[] = [];
    const gitDependencies = {
      ...defaultGitDependencies,
      exec: async (command: string, args: string[]) => {
        if (command === "lsof") throw Object.assign(new Error("none"), { code: 1 });
        calls.push(args[0]!);
        throw new Error("crew git broke");
      },
    };
    await expect(runCrew({ config: { ...baseConfig, targetRepoPath: join(root, "missing"), model: "google:gemini-2.5-flash" }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, gitDependencies, now: () => new Date("2026-12-20T12:00:00.000Z") })).rejects.toThrow("Target repository has no .git directory");
    expect(calls).toEqual(["add"]);
    await expect(readFile(join(root, ".git/index.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(root, "runs/state/crew.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toContain("run log not published: crew git broke");
  });

  it("rejects a target without a .git directory", async () => {
    const root = await tempDir();
    await expect(runCrew({ config: { ...baseConfig, targetRepoPath: join(root, "missing") }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0 })).rejects.toThrow(`Target repository has no .git directory: ${join(root, "missing")}`);
  });

  it("does not submit or run any stages again for an already finished item", async () => {
    const root = await tempDir();
    const config = await testConfig(root);
    const options = { config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    await writeFile(join(config.targetRepoPath, "tracked.txt"), "modified after completion\n");
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const before = await store.list();
    await runCrew(options);
    expect(await readFile(join(config.targetRepoPath, "tracked.txt"), "utf8")).toBe("original\n");
    expect(await store.list()).toEqual(before);
    expect((await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).trim().split("\n")).toHaveLength(13);
  });
});
