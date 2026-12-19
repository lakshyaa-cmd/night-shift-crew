import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { agent, createOmega, DurableRunController, FileDurableRunStore, tool, type ModelRequest } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { runCrew } from "../src/crew/stages.js";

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
  if (originalOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = originalOmegaHome;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await Promise.all(children.splice(0).map(async (child) => {
    if (child.exitCode === null && child.signalCode === null) await once(child, "close");
  }));
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const config = {
  targetRepoPath: "../chrono", targetRepoSlug: "lakshyaa-cmd/chrono", baseBranch: "master",
  hours: 1, maxFiles: 1, budgetUsd: 5, model: "scripted", ruleAllowlist: [], sabotageMutants: 3,
};
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function spawnCrew(root: string, delayMs: number) {
  const configPath = join(root, "nightshift.yml");
  const runsDir = join(root, "runs");
  const code = `import { runCrew } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/crew/stages.ts")).href)}; import { loadConfig } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/config.ts")).href)}; await runCrew({ config: loadConfig(${JSON.stringify(configPath)}), runsDir: ${JSON.stringify(runsDir)}, stateDir: ${JSON.stringify(join(runsDir, "state"))}, delayMs: ${delayMs} });`;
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

describe("durable work item stages", () => {
  it("runs the seven stages once with prior succeeded outputs in each handoff", async () => {
    const root = await tempDir();
    const now = () => new Date("2026-12-20T12:00:00.000Z");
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
    expect(timeline.trim().split("\n")).toHaveLength(7);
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

    await runCrew({ config, runsDir: join(root, "runs"), stateDir, delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") });
    const records = await store.list();
    expect(records).toHaveLength(7);
    expect(records.every((record) => record.status === "succeeded")).toBe(true);
    expect(JSON.parse(records[0]!.output!.content as string)).toMatchObject({ file: "placeholder.ts" });
  });

  it("logs a failed stage and continues with the next item", async () => {
    const root = await tempDir();
    const options = {
      config: { ...config, maxFiles: 2 }, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"),
      delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z"), failStage: { item: "item-1", stage: "test" as const },
    };
    await runCrew(options);
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const records = await store.list();
    expect(records.find((record) => record.metadata?.item === "item-1" && record.metadata?.stage === "test")?.status).toBe("failed");
    expect(records.filter((record) => record.metadata?.item === "item-2" && record.status === "succeeded")).toHaveLength(7);
    const log = await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8");
    expect(log).toContain("gave up: test failed: injected stage failure");
    const before = log;
    await runCrew(options);
    expect(await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).toBe(before);
  });

  it("replays an interrupted stage's tool after SIGKILL without repeating finished stages", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    await writeFile(join(root, "nightshift.yml"), [
      "targetRepoPath: ../chrono", "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 1", "budgetUsd: 5", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "",
    ].join("\n"));
    const first = spawnCrew(root, 1_500);
    await waitForInterruptedStage(root, first);
    const firstExit = once(first.child, "close");
    expect(first.child.kill("SIGKILL")).toBe(true);
    const [firstCode, firstSignal] = await firstExit as [number | null, NodeJS.Signals | null];
    expect(firstCode).toBeNull();
    expect(firstSignal).toBe("SIGKILL");

    const restarted = spawnCrew(root, 1_500);
    const [code, signal] = await once(restarted.child, "close") as [number | null, NodeJS.Signals | null];
    expect({ code, signal, output: restarted.output() }).toMatchObject({ code: 0, signal: null });
    const records = await new FileDurableRunStore(join(root, "runs/state/runs.json")).list();
    expect(records, JSON.stringify(records.map((record) => ({ stage: record.metadata?.stage, status: record.status, error: record.error, content: record.output?.content })))).toHaveLength(7);
    expect(records.every((record) => record.status === "succeeded")).toBe(true);
    expect(records.some((record) => record.status === "failed")).toBe(false);
    const started = new Date(await readFile(join(root, "runs/state/start-time"), "utf8"));
    const dateDir = [started.getFullYear(), String(started.getMonth() + 1).padStart(2, "0"), String(started.getDate()).padStart(2, "0")].join("-");
    const log = await readFile(join(root, "runs", dateDir, "timeline.log"), "utf8");
    for (const stage of ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"]) {
      expect(log.split("\n").filter((line) => line.endsWith(`handoff item-1: ${stage} complete`))).toHaveLength(1);
    }
  }, 45_000);

  it("does not submit or run any stages again for an already finished item", async () => {
    const root = await tempDir();
    const options = { config, runsDir: join(root, "runs"), stateDir: join(root, "runs/state"), delayMs: 0, now: () => new Date("2026-12-20T12:00:00.000Z") };
    await runCrew(options);
    const store = new FileDurableRunStore(join(root, "runs/state/runs.json"));
    const before = await store.list();
    await runCrew(options);
    expect(await store.list()).toEqual(before);
    expect((await readFile(join(root, "runs/2026-12-20/timeline.log"), "utf8")).trim().split("\n")).toHaveLength(7);
  });
});
