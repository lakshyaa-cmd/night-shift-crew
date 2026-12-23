import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agent, createOmega, tool } from "@future-agi/omega-sdk";
import { DurableRunController, FileDurableRunStore, type ModelRequest } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { defaultGitDependencies } from "../src/crew/git.js";
import { baseConfig, cleanup, initTarget, repoRoot, runCrew, spawnCrew, tempDir, testConfig } from "./crew-helpers.js";

afterEach(cleanup);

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

  it("restarts after attempt one failed during backoff and runs attempt two exactly once", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    const target = await initTarget(root);
    await writeFile(join(root, "nightshift.yml"), [
      `targetRepoPath: ${target}`, "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 1", "budgetUsd: 5", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "tirionProvider: claude_code", "tirionModel: claude-sonnet-5-6", 'tirionUntil: "2026-12-24T00:00:00+05:30"', "",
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
      "hours: 1", "maxFiles: 1", "budgetUsd: 5", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "tirionProvider: claude_code", "tirionModel: claude-sonnet-5-6", 'tirionUntil: "2026-12-24T00:00:00+05:30"', "",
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
});
