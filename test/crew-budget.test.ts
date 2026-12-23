import { readFile, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agent, createOmega, tool } from "@future-agi/omega-sdk";
import { DurableRunController, FileDurableRunStore, type ModelRequest } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { nightSpentUsd } from "../src/crew/budget.js";
import { baseConfig, cleanup, initTarget, repoRoot, runCrew, spawnCrew, tempDir } from "./crew-helpers.js";

afterEach(cleanup);

describe("durable work item stages", () => {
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
      "hours: 1", "maxFiles: 2", "budgetUsd: 0.05", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "tirionProvider: claude_code", "tirionModel: claude-sonnet-5-6", 'tirionUntil: "2026-12-24T00:00:00+05:30"', "",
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

  it("recovers an interrupted over-budget report immediately without starting another item", async () => {
    const root = await tempDir();
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    const target = await initTarget(root);
    await writeFile(join(root, "nightshift.yml"), [
      `targetRepoPath: ${target}`, "targetRepoSlug: lakshyaa-cmd/chrono", "baseBranch: master",
      "hours: 1", "maxFiles: 2", "budgetUsd: 0.05", "maxCallUsd: 0.01", "model: scripted", "ruleAllowlist: []", "sabotageMutants: 3", "tirionProvider: claude_code", "tirionModel: claude-sonnet-5-6", 'tirionUntil: "2026-12-24T00:00:00+05:30"', "",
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
});
