import { agent, createOmega, tool, type OmegaAgent } from "@future-agi/omega-sdk";
import {
  createProviderFromModel, createSpendBudgetLedger, createSpendBudgetedModelProvider,
  DurableRunController, DurableRunWorker, FileDurableRunStore,
  type DurableRunRecord, type JsonObject, type ModelRequest,
} from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { link, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import type { NightshiftConfig } from "../config.js";
import { appendTimelineEvent, runDirFor } from "../log/timeline.js";
import { buildReceipt, formatReceipt, resumedStageNames } from "./receipt.js";
import { STAGES, type Stage } from "./stage-names.js";
export { STAGES, type Stage } from "./stage-names.js";
import { appendSpend, modelSpendHook, nightSpentUsd, stageSpentUsd } from "./budget.js";

const execFileAsync = promisify(execFile);

export interface Handoff { item: string; file: string; previous: { stage: Stage; output: unknown }[]; stopped?: "budget"; attempt?: number }
export interface ScoutResult { file: string; note: string }
export interface TestResult { tests: string; note: string }
export interface SabotageResult { caught: number; total: number; note: string }
export interface FixResult { fixed: string[]; note: string }
export interface GateResult { accepted: boolean; note: string }
export interface TimeMachineResult { bugsCaught: number; note: string }
export interface ReportResult { report: string; note: string }
type StageResult = ScoutResult | TestResult | SabotageResult | FixResult | GateResult | TimeMachineResult | ReportResult;

export type AttemptDecision = { kind: "done" } | { kind: "run"; attempt: number; waitMs: number } | { kind: "gaveUp"; reason: string };

export function nextAttempt(records: readonly DurableRunRecord[], item: string, stage: Stage, delaysMs: readonly number[], now: number): AttemptDecision {
  const attempts = records.filter((record) => record.metadata?.item === item && record.metadata?.stage === stage)
    .map((record) => ({ record, attempt: typeof record.metadata?.attempt === "number" ? record.metadata.attempt : 1 }))
    .sort((a, b) => a.attempt - b.attempt);
  const latest = attempts.at(-1);
  if (!latest) return { kind: "run", attempt: 1, waitMs: 0 };
  if (latest.record.metadata?.gaveUp === true) return { kind: "gaveUp", reason: latest.record.error ?? "stage was given up" };
  if (latest.record.status === "succeeded") return { kind: "done" };
  if (latest.record.status === "queued" || latest.record.status === "running") return { kind: "run", attempt: latest.attempt, waitMs: 0 };
  if (latest.record.status !== "failed") return { kind: "gaveUp", reason: latest.record.error ?? `stage ended with status ${latest.record.status}` };
  if (latest.attempt >= 3) return { kind: "gaveUp", reason: latest.record.error ?? "unknown error" };
  const delay = delaysMs[latest.attempt - 1] ?? 0;
  const ended = latest.record.endedAt ? Date.parse(latest.record.endedAt) : now;
  return { kind: "run", attempt: latest.attempt + 1, waitMs: Math.max(0, delay - (now - ended)) };
}

export interface CrewOptions {
  config: NightshiftConfig;
  runsDir?: string;
  stateDir?: string;
  delayMs?: number;
  now?: () => Date;
  workerId?: string;
  failStage?: { item: string; stage: Stage; times?: number };
  retryDelaysMs?: [number, number];
  stageCostUsd?: number;
}

function makeScriptedModel() {
  return functionModel({
    id: "scripted",
    respond: (request: ModelRequest) => {
      const result = [...request.messages].reverse().find((message) => message.role === "tool");
      if (result) return { content: typeof result.content === "string" ? result.content : JSON.stringify(result.content) };
      const selected = request.tools[0];
      const input = [...request.messages].reverse().find((message) => message.role === "user")?.content;
      if (!selected || typeof input !== "string") throw new Error("Expected a tool and JSON handoff");
      return { content: "", toolCalls: [{ id: `call-${request.agent.id}`, name: selected.name, arguments: { handoff: input } }] };
    },
  });
}

function placeholder(stage: Stage, file: string): StageResult {
  switch (stage) {
    case "scout": return { file: "placeholder.ts", note: "placeholder scout selected file" };
    case "test": return { tests: `placeholder tests for ${file}`, note: "placeholder tests" };
    case "sabotage": return { caught: 0, total: 0, note: "placeholder sabotage" };
    case "fix": return { fixed: [], note: "placeholder fix" };
    case "gate": return { accepted: false, note: "placeholder gate" };
    case "timeMachine": return { bugsCaught: 0, note: "placeholder time machine" };
    case "report": return { report: "placeholder report", note: "placeholder report" };
  }
}

function createStageAgents(model: string, delayMs: number, runDir: string, stateDir: string, now: () => Date, failStage?: CrewOptions["failStage"], stageCostUsd = 0): OmegaAgent[] {
  return STAGES.map((stage) => {
    const stageTool = tool({
      name: `${stage}_work`,
      description: `Perform ${stage} and return its result as JSON.`,
      inputSchema: { handoff: "string" },
      execute: async ({ handoff }: { handoff: string }) => {
        const data = JSON.parse(handoff) as Handoff;
        if (stageCostUsd) await appendSpend(stateDir, { at: now().toISOString(), source: "tool", item: data.item, stage, usd: stageCostUsd });
        const failedAttempts = failStage?.item === data.item && failStage.stage === stage ? (failStage.times ?? Number.POSITIVE_INFINITY) : 0;
        if (failedAttempts > 0) {
          const attempt = data.attempt ?? 1;
          if (attempt <= failedAttempts) throw new Error("injected stage failure");
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const result = placeholder(stage, data.file);
        await appendTimelineEvent(runDir, { agent: stage, step: stage, file: data.file, note: `handoff ${data.item}: ${stage} complete; cost $${(await stageSpentUsd(stateDir, data.item, stage)).toFixed(2)}, total $${(await nightSpentUsd(stateDir)).toFixed(2)}` }, now);
        return result as unknown as JsonObject;
      },
    });
    return agent({
      id: `night-shift-${stage}`,
      name: `Night Shift ${stage}`,
      instructions: `You are the ${stage} stage. Call your one tool exactly once with the supplied handoff, then answer with its JSON result.`,
      model,
      tools: [stageTool],
    });
  });
}

function scoutFile(record: { output?: { content?: unknown } } | undefined): string {
  const output = parseResult(record?.output?.content);
  return output && typeof output === "object" && "file" in output && typeof output.file === "string" ? output.file : "pending.ts";
}

function parseResult(content: unknown): unknown {
  if (typeof content !== "string") return content;
  try { return JSON.parse(content) as unknown; } catch { return content; }
}

async function loadStartTime(path: string, now: () => Date): Promise<Date> {
  await mkdir(dirname(path), { recursive: true });
  try {
    const date = new Date(await readFile(path, "utf8"));
    if (!Number.isFinite(date.getTime())) throw new Error(`Invalid persisted start time: ${path}`);
    return date;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const date = now();
    try { await writeFile(path, date.toISOString(), { flag: "wx" }); }
    catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
      return loadStartTime(path, now);
    }
    return date;
  }
}

export interface ProcessDetails { command: string; startTime: string }
export function isCrewLockHolder(pid: number, expectedStartTime: string | undefined, details: ProcessDetails): boolean {
  return details.command.includes("src/main.ts") && (expectedStartTime === undefined || details.startTime.trim() === expectedStartTime.trim());
}

async function processDetails(pid: number): Promise<ProcessDetails> {
  const [{ stdout: command }, { stdout: startTime }] = await Promise.all([
    execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "command="]),
    execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "lstart="]),
  ]);
  return { command, startTime };
}

async function isCrewProcess(pid: number, expectedStartTime?: string): Promise<boolean> {
  if (pid === process.pid) {
    if (expectedStartTime === undefined) return false;
    return (await processDetails(pid)).startTime.trim() === expectedStartTime.trim();
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  }
  try {
    return isCrewLockHolder(pid, expectedStartTime, await processDetails(pid));
  } catch {
    return false;
  }
}

async function cleanStaleLockTemps(stateDir: string): Promise<void> {
  const entries = await readdir(stateDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    const match = /^crew\.lock\.(\d+)\./.exec(entry);
    if (match && Number(match[1]) !== process.pid && !(await isCrewProcess(Number(match[1])))) await rm(join(stateDir, entry), { force: true });
  }
}

async function removeOwnLockTemps(stateDir: string): Promise<void> {
  const prefix = `crew.lock.${process.pid}.`;
  const entries = await readdir(stateDir).catch(() => []);
  await Promise.all(entries.filter((entry) => entry.startsWith(prefix)).map((entry) => rm(join(stateDir, entry), { force: true })));
}

export class CrewAlreadyRunningError extends Error {
  readonly code = "CREW_ALREADY_RUNNING";
  constructor(pid?: number) { super(`another crew is running (pid ${pid ?? "unknown"})`); }
}

async function acquireCrewLock(stateDir: string, runDir: string, now: () => Date): Promise<string> {
  await mkdir(stateDir, { recursive: true });
  const lockPath = join(stateDir, "crew.lock");
  const tempPath = `${lockPath}.${process.pid}.${randomUUID()}`;
  const ownStartTime = (await processDetails(process.pid)).startTime.trim();
  await writeFile(tempPath, JSON.stringify({ pid: process.pid, startTime: ownStartTime }), { flag: "wx" });
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await link(tempPath, lockPath);
        return lockPath;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const lockText = await readFile(lockPath, "utf8").catch((readError: NodeJS.ErrnoException) => {
          if (readError.code === "ENOENT") return "";
          throw readError;
        });
        let owner: { pid?: number; startTime?: string } = {};
        try { owner = JSON.parse(lockText) as typeof owner; } catch { /* stale/legacy lock */ }
        const pid = owner.pid;
        const alive = Number.isInteger(pid) && (pid ?? 0) > 0 && typeof owner.startTime === "string"
          ? await isCrewProcess(pid!, owner.startTime) : false;
        if (alive) throw new CrewAlreadyRunningError(pid!);
        // shortcut: two starts reclaiming the same stale lock in the same millisecond could both proceed; the supervisor starts one crew at a time, so this is accepted; use an OS-level lock if that changes.
        const currentText = await readFile(lockPath, "utf8").catch((readError: NodeJS.ErrnoException) => {
          if (readError.code === "ENOENT") return "";
          throw readError;
        });
        if (currentText === lockText) {
          await rm(lockPath, { force: true });
          await appendTimelineEvent(runDir, { agent: "crew", step: "lock", note: "removed stale crew lock" }, now);
        }
      }
    }
    const lockText = await readFile(lockPath, "utf8").catch(() => "");
    let pid: number | undefined;
    try { pid = (JSON.parse(lockText) as { pid?: number }).pid; } catch { /* report unknown owner */ }
    throw new CrewAlreadyRunningError(Number.isInteger(pid) && (pid ?? 0) > 0 ? pid! : undefined);
  } finally {
    await rm(tempPath, { force: true });
  }
}

export async function runCrew(options: CrewOptions): Promise<void> {
  const runsDir = options.runsDir ?? "runs";
  const stateDir = options.stateDir ?? join(runsDir, "state");
  const now = options.now ?? (() => new Date());
  const delayMs = options.delayMs ?? 20_000;
  if (delayMs < 0) throw new Error("delayMs must not be negative");
  const retryDelaysMs = options.retryDelaysMs ?? [60_000, 300_000];
  if (retryDelaysMs.some((delay) => delay < 0)) throw new Error("retryDelaysMs must not be negative");
  const started = await loadStartTime(join(stateDir, "start-time"), now);
  const runDir = runDirFor(runsDir, started);
  await cleanStaleLockTemps(stateDir);
  const lockPath = await acquireCrewLock(stateDir, runDir, now);
  try {
  const store = new FileDurableRunStore(join(stateDir, "runs.json"));
  const model = options.config.model === "scripted" ? makeScriptedModel() : createProviderFromModel(options.config.model);
  const spendContext = { item: "-", stage: "-" };
  const provider = options.config.model === "scripted" ? model : createSpendBudgetedModelProvider(model, createSpendBudgetLedger({
    policy: { maxRunUsd: options.config.budgetUsd, mode: "block" },
    initialSpend: { inputTokens: 0, outputTokens: 0, totalTokens: 0, usd: await nightSpentUsd(stateDir) },
    onSettle: modelSpendHook(stateDir, () => spendContext),
  }));
  const agents = createStageAgents(model.id, delayMs, runDir, stateDir, now, options.failStage, options.stageCostUsd);
  const app = createOmega({ providers: [provider], agents, journal: false });
  const controller = new DurableRunController({ runtime: app.runtime, store });
  const maxTime = options.config.hours * 60 * 60 * 1000;
  const rows = buildReceipt(await store.list());
  const receipt = formatReceipt(rows);
  console.log(receipt);
  await appendTimelineEvent(runDir, { agent: "crew", step: "resume", note: receipt.split("\n").at(-1) }, now);

  const target = resolve(options.config.targetRepoPath);
  try {
    if (!(await stat(join(target, ".git"))).isDirectory()) throw new Error(`Target repository has no .git directory: ${target}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`Target repository has no .git directory: ${target}`);
    throw error;
  }
  const lock = join(target, ".git", "index.lock");
  if (await stat(lock).then(() => true, (error: NodeJS.ErrnoException) => error.code === "ENOENT" ? false : Promise.reject(error))) {
    // shortcut: the crew is the only git user of the target clone at night, so a lock present at startup is ours and stale; check for a live git process if that changes.
    await rm(lock);
    await appendTimelineEvent(runDir, { agent: "crew", step: "cleanup", note: "removed stale .git/index.lock" }, now);
  }
  const resumed = resumedStageNames(rows);
  if (resumed.length) {
    await execFileAsync("git", ["checkout", "--", "."], { cwd: target });
    await appendTimelineEvent(runDir, { agent: "crew", step: "cleanup", note: `restored interrupted work: ${resumed.join(", ")}` }, now);
  }
  const unfinished = (await store.list()).find((record) => record.status === "running" || record.status === "queued");
  if (unfinished) Object.assign(spendContext, { item: String(unfinished.metadata?.item ?? "-"), stage: String(unfinished.metadata?.stage ?? "-") });
  if (await nightSpentUsd(stateDir) <= options.config.budgetUsd || unfinished?.metadata?.stage === "report") {
    await new DurableRunWorker({ controller, workerId: options.workerId ?? "night-shift-worker", maxRuns: 1, idleTimeoutMs: 50, recoverStaleAfterMs: 1 }).run();
  }

  let budgetLogged = false;
  const logBudget = async (spent: number): Promise<void> => {
    if (budgetLogged) return;
    budgetLogged = true;
    await appendTimelineEvent(runDir, { agent: "crew", step: "budget", note: `stopped: budget ($${spent.toFixed(2)} of $${options.config.budgetUsd.toFixed(2)})` }, now);
  };
  for (let itemNo = 1; itemNo <= options.config.maxFiles && now().getTime() - started.getTime() < maxTime; itemNo += 1) {
    const item = `item-${itemNo}`;
    let records = await store.list();
    const itemRecords = records.filter((record) => record.metadata?.item === item);
    const itemStartSpent = await nightSpentUsd(stateDir);
    if (itemStartSpent > options.config.budgetUsd && itemRecords.length === 0) {
      await logBudget(itemStartSpent);
      return;
    }
    const failed = itemRecords.find((record) => record.metadata?.gaveUp === true || (record.status === "failed" && (typeof record.metadata?.attempt === "number" ? record.metadata.attempt : 1) >= 3));
    if (failed) {
      if (!failed.metadata?.gaveUpLogged) {
        const stage = String(failed.metadata?.stage ?? "unknown");
        const input = JSON.parse(failed.input.input as string) as Handoff;
        await appendTimelineEvent(runDir, { agent: stage, step: stage, file: input.file, note: `gave up: ${stage} failed: ${failed.error ?? "unknown error"}` }, now);
        await store.update(failed.id, { metadata: { ...failed.metadata, gaveUpLogged: true } });
      }
      continue;
    }
    let file = scoutFile(itemRecords.find((record) => record.metadata?.stage === "scout" && record.status === "succeeded"));
    let budgetStopped = itemStartSpent > options.config.budgetUsd;
    for (const stage of STAGES) {
      if (now().getTime() - started.getTime() >= maxTime) break;
      records = await store.list();
      const spent = await nightSpentUsd(stateDir);
      if (spent > options.config.budgetUsd) {
        budgetStopped = true;
        await logBudget(spent);
        if (stage !== "report") continue;
      }
      const succeeded = records.filter((record) => record.metadata?.item === item && record.status === "succeeded");
      if (succeeded.some((record) => record.metadata?.stage === stage)) continue;
      const previous = STAGES.slice(0, STAGES.indexOf(stage)).flatMap((prior) => {
        const record = succeeded.find((entry) => entry.metadata?.stage === prior);
        return record ? [{ stage: prior, output: parseResult(record.output?.content) }] : [];
      });
      const selectedAgent = agents[STAGES.indexOf(stage)]!;
      Object.assign(spendContext, { item, stage });
      let stageRun: DurableRunRecord | undefined;
      while (true) {
        const stageRecords = await store.list();
        const decision = nextAttempt(stageRecords, item, stage, retryDelaysMs, now().getTime());
        if (decision.kind === "done") {
          stageRun = stageRecords.filter((record) => record.metadata?.item === item && record.metadata?.stage === stage && record.status === "succeeded").at(-1);
          break;
        }
        if (await nightSpentUsd(stateDir) > options.config.budgetUsd && stage !== "report") {
          budgetStopped = true;
          await logBudget(await nightSpentUsd(stateDir));
          break;
        }
        if (decision.kind === "gaveUp") {
          const prior = (await store.list()).filter((record) => record.metadata?.item === item && record.metadata?.stage === stage).at(-1);
          const reason = decision.reason;
          if (!prior?.metadata?.gaveUpLogged) {
            const terminalFailure = prior?.status === "failed";
            await appendTimelineEvent(runDir, { agent: stage, step: stage, file, note: terminalFailure ? `gave up: ${stage} failed: ${reason}` : `gave up: ${stage}: ${reason}` }, now);
            if (prior) await store.update(prior.id, {
              status: "failed",
              error: reason,
              metadata: { ...prior.metadata, gaveUp: true, gaveUpLogged: true },
            });
          }
          break;
        }
        if (now().getTime() - started.getTime() + decision.waitMs >= maxTime) break;
        if (decision.waitMs) await new Promise((resolve) => setTimeout(resolve, decision.waitMs));
        const handoff: Handoff = { item, file, previous, attempt: decision.attempt, ...(budgetStopped && stage === "report" ? { stopped: "budget" as const } : {}) };
        const submitted = await controller.submitIfAbsent(
          selectedAgent.spec,
          { input: JSON.stringify(handoff) },
          (runs) => runs.some((run) => run.metadata?.item === item && run.metadata?.stage === stage && run.metadata?.attempt === decision.attempt),
          { metadata: { item, stage, attempt: decision.attempt } },
        );
        if (submitted?.status !== "succeeded") {
          await new DurableRunWorker({ controller, workerId: options.workerId ?? "night-shift-worker", maxRuns: 1, recoverStaleAfterMs: 60_000 }).run();
        }
        stageRun = (await store.list()).find((run) => run.metadata?.item === item && run.metadata?.stage === stage && run.metadata?.attempt === decision.attempt);
        const toolFailure = stageRun?.output?.toolResults.find((result) => !result.ok);
        if (stageRun?.status === "succeeded" && toolFailure) stageRun = await store.update(stageRun.id, { status: "failed", error: toolFailure.error ?? "stage tool failed" });
        if (stageRun?.status === "failed") {
          if (decision.attempt < 3) await appendTimelineEvent(runDir, { agent: stage, step: stage, file, note: `retry ${decision.attempt + 1}/3 ${stage}: ${stageRun.error ?? "unknown error"}` }, now);
          continue;
        }
        if (stageRun?.status !== "succeeded") {
          const reason = stageRun ? `stage ended with status ${stageRun.status}` : "stage run missing";
          await appendTimelineEvent(runDir, { agent: stage, step: stage, file, note: `gave up: ${stage}: ${reason}` }, now);
          if (stageRun) await store.update(stageRun.id, {
            status: "failed",
            error: reason,
            metadata: { ...stageRun.metadata, gaveUp: true, gaveUpLogged: true },
          });
          break;
        }
      }
      if (budgetStopped && stage !== "report") continue;
      if (stageRun?.status !== "succeeded") break;
      if (stage === "scout") file = scoutFile(stageRun);
      const totalAfterStage = await nightSpentUsd(stateDir);
      if (totalAfterStage > options.config.budgetUsd) {
        budgetStopped = true;
        await logBudget(totalAfterStage);
      }
    }
    if (budgetStopped || await nightSpentUsd(stateDir) > options.config.budgetUsd) return;
  }
  } finally {
    const owner = await readFile(lockPath, "utf8").catch(() => "");
    let ownerPid: number | undefined;
    try { ownerPid = (JSON.parse(owner) as { pid?: number }).pid; } catch { /* lock was replaced */ }
    if (ownerPid === process.pid) await rm(lockPath, { force: true });
    await removeOwnLockTemps(stateDir);
  }
}
