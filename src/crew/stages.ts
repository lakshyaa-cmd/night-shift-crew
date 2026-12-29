import { agent, createOmega, tool, type OmegaAgent } from "@future-agi/omega-sdk";
import {
  createProviderFromModel, DurableRunClaimError, DurableRunController, DurableRunWorker, FileDurableRunStore,
  type DurableRunRecord, type JsonObject, type ModelRequest,
} from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { link, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { assertModelPriced, assertTargetRepo, isClaudeModel, type ConfigLoadError, type NightshiftConfig } from "../config.js";
import { publishRunLog } from "../log/publish.js";
import { appendTimelineEvent, runDirFor, type TimelineEvent } from "../log/timeline.js";
import { childEnv } from "./child-env.js";
import { buildReceipt, formatReceipt, resumedStageNames } from "./receipt.js";
import { STAGES, type Stage } from "./stage-names.js";
export { STAGES, type Stage } from "./stage-names.js";
import { appendSpend, assertCallBudget, guardModelProvider, modelSpendHook, nightSpentUsd, overBudget, stageSpentUsd } from "./budget.js";
import { stageError, stageStatus, stageSucceeded, stoppedForBudget } from "./stage-success.js";
import { defaultGitDependencies, nightItemId, prepareItem, removeStaleIndexLock, type GitDependencies } from "./git.js";
import { buildStageWork, type WorkContext } from "../work/stage-work.js";
import { macSay } from "../work/dashboard.js";
import { writeNightReport, type ItemResult } from "../work/report.js";
export { stageSucceeded } from "./stage-success.js";

const execFileAsync = promisify(execFile);
const LOCAL_REPORT = "local-report";
const REPORT_MOVED = "stopped: budget (report moved to the local template (no model))";
// The handoff's file until Scout names one; never shown in the timeline.
const NO_FILE = "pending.ts";
const shownFile = (file: string) => file === NO_FILE ? undefined : file;
class HoursCapReached extends Error {}
const PUBLISH_INTERVAL_MS = 30 * 60_000;
let activeRunId: string | undefined;
export function currentRunId(): string | undefined { return activeRunId; }

export interface Handoff { item: string; file: string; previous: { stage: Stage; output: unknown }[]; stopped?: "budget"; attempt?: number; series?: number; failed?: { stage: Stage; error: string } }
export interface ScoutResult { file: string; note: string }
export interface TestResult { tests: string; note: string }
export interface SabotageResult { caught: number; total: number; note: string }
export interface FixResult { fixed: string[]; note: string }
export interface GateResult { accepted: boolean; note: string }
export interface TimeMachineResult { bugsCaught: number; note: string }
export interface ReportResult { report: string; note: string }
/** What a stage knows about its own work; each fills a timeline column. */
export interface StageRefs { tirionSession?: string; sha?: string; sonarAnalysis?: string }
export type StageResult = StageRefs & (ScoutResult | TestResult | SabotageResult | FixResult | GateResult | TimeMachineResult | ReportResult | { status: "not built" | "no more files" });
export type StageWork = (handoff: Handoff) => Promise<StageResult>;
const WRITER = "night-shift-writer";

export type AttemptDecision = { kind: "done" } | { kind: "run"; attempt: number; waitMs: number; series: number } | { kind: "gaveUp"; reason: string } | { kind: "budget" };
export type FailurePauseDecision = { kind: "none" } | { kind: "pause"; waitMs: number; recordId: string };

function itemHasPendingWork(records: readonly DurableRunRecord[], item: string): boolean {
  const current = records.filter((record) => record.metadata?.item === item);
  if (current.some((record) => record.status === "queued" || record.status === "running")) return true;
  if (current.some((record) => record.metadata?.pausedRetry === true && record.metadata?.pauseConsumed !== true)) return true;
  const stages = new Set(current.map((record) => record.metadata?.stage).filter((stage): stage is Stage => typeof stage === "string"));
  return [...stages].some((stage) => nextAttempt(records, item, stage, [0, 0], Date.now()).kind === "run");
}

function lastSucceededSha(records: readonly DurableRunRecord[]): string | undefined {
  return records.filter((record) => stageSucceeded(record))
    .sort((a, b) => String(a.endedAt ?? a.updatedAt).localeCompare(String(b.endedAt ?? b.updatedAt)))
    .map((record) => parseResult(record.output?.toolResults?.[0]?.content))
    .filter((result): result is { sha: string } => typeof result === "object" && result !== null && "sha" in result && typeof result.sha === "string")
    .at(-1)?.sha;
}

function isGivenUp(record: DurableRunRecord): boolean {
  return record.metadata?.gaveUp === true && record.metadata?.pausedRetry !== true || ((record.status === "failed" || record.status === "succeeded" && !stageSucceeded(record)) && !record.error?.startsWith("stopped: budget") && Number(record.metadata?.series ?? 0) === 1 && Number(record.metadata?.attempt ?? 1) >= 3);
}

// Why this item is the night's last: Scout found no file, or is not built.
function endOfWork(records: readonly DurableRunRecord[], item: string): string | undefined {
  const scout = records.find((record) => record.metadata?.item === item && record.metadata?.stage === "scout" && stageSucceeded(record));
  const status = scout && stageStatus(scout);
  if (status === "no more files") return "no more files";
  return status === "not built" ? "no more files: scout not built" : undefined;
}

// The first item neither finished nor given up, and its first stage still to do. Over budget, no new item would start.
function nextWork(records: readonly DurableRunRecord[], maxFiles: number, budgetSpent: boolean): { item: string; stage: Stage } | undefined {
  for (let itemNo = 1; itemNo <= maxFiles; itemNo += 1) {
    const item = `item-${itemNo}`;
    const own = records.filter((record) => record.metadata?.item === item);
    const done = new Set(own.filter((record) => stageSucceeded(record)).map((record) => record.metadata?.stage));
    const end = endOfWork(own, item);
    if (end === "no more files") return undefined;
    if (done.has("report") || own.some(isGivenUp)) {
      if (end) return undefined;
      continue;
    }
    if (!own.length && budgetSpent) return undefined;
    return { item, stage: STAGES.find((stage) => !done.has(stage))! };
  }
  return undefined;
}

export function pauseFitsHours(elapsedMs: number, waitMs: number, maxTimeMs: number): boolean {
  return elapsedMs + waitMs < maxTimeMs;
}

export function sameFailurePause(records: readonly DurableRunRecord[], item: string, error: string, now: number, pauseMs: number): FailurePauseDecision {
  if (error.startsWith("stopped: budget")) return { kind: "none" };
  const current = records.filter((record) => record.metadata?.item === item);
  const pending = current.find((record) => record.metadata?.pausedRetry === true && record.metadata?.pauseConsumed !== true);
  if (pending) {
    const started = Date.parse(String(pending.metadata?.pauseStartedAt ?? pending.endedAt ?? pending.updatedAt));
    return { kind: "pause", recordId: pending.id, waitMs: Number.isFinite(started) ? Math.min(pauseMs, Math.max(0, pauseMs - (now - started))) : pauseMs };
  }
  const number = /^item-(\d+)$/.exec(item);
  if (!number || current.some((record) => record.metadata?.pausedRetry === true)) return { kind: "none" };
  const previousItem = `item-${Number(number[1]) - 1}`;
  const previous = records.filter((record) => record.metadata?.item === previousItem && record.metadata?.gaveUp === true).at(-1);
  const terminal = current.find((record) => record.metadata?.stage && (record.status === "failed" || record.status === "succeeded" && !stageSucceeded(record)) && Number(record.metadata?.attempt ?? 1) >= 3);
  if (!previous || !terminal || (previous.error ?? "unknown error") !== error) return { kind: "none" };
  const endedAt = Date.parse(terminal.endedAt ?? terminal.updatedAt);
  return { kind: "pause", recordId: terminal.id, waitMs: Number.isFinite(endedAt) ? Math.min(pauseMs, Math.max(0, pauseMs - (now - endedAt))) : pauseMs };
}

export function nextAttempt(records: readonly DurableRunRecord[], item: string, stage: Stage, delaysMs: readonly number[], now: number, budgetStopped = false): AttemptDecision {
  const all = records.filter((record) => record.metadata?.item === item && record.metadata?.stage === stage);
  const priorSeries = all.filter((record) => Number(record.metadata?.series ?? 0) === 0);
  const series = priorSeries.some((record) => record.metadata?.pausedRetry === true && record.metadata?.pauseConsumed === true) ? 1 : Math.max(0, ...all.map((record) => Number(record.metadata?.series ?? 0)));
  const attempts = all.filter((record) => Number(record.metadata?.series ?? 0) === series)
    .map((record) => ({ record, attempt: typeof record.metadata?.attempt === "number" ? record.metadata.attempt : 1 }))
    .sort((a, b) => a.attempt - b.attempt);
  const latest = attempts.at(-1);
  if (!latest) return { kind: "run", attempt: 1, waitMs: 0, series };
  // A budget stop never ends the report: its next attempt runs on the local model.
  if (stoppedForBudget(latest.record)) return stage === "report" ? { kind: "run", attempt: latest.attempt + 1, waitMs: 0, series } : { kind: "budget" };
  if (latest.record.metadata?.gaveUp === true) return { kind: "gaveUp", reason: latest.record.error ?? "stage was given up" };
  if (stageSucceeded(latest.record)) return { kind: "done" };
  if (latest.record.status === "queued" || latest.record.status === "running") return { kind: "run", attempt: latest.attempt, waitMs: 0, series };
  if (budgetStopped && stage !== "report") return { kind: "budget" };
  const failed = latest.record.status === "failed" || latest.record.status === "succeeded";
  if (!failed) return { kind: "gaveUp", reason: latest.record.error ?? `stage ended with status ${latest.record.status}` };
  const reason = latest.record.error ?? (latest.record.status === "succeeded" ? "stage did not return exactly one successful tool result" : "unknown error");
  if (latest.attempt >= 3) return { kind: "gaveUp", reason };
  const delay = delaysMs[latest.attempt - 1] ?? 0;
  const ended = latest.record.endedAt ? Date.parse(latest.record.endedAt) : Number.NaN;
  const waitMs = Number.isFinite(ended) ? Math.min(delay, Math.max(0, delay - (now - ended))) : delay;
  return { kind: "run", attempt: latest.attempt + 1, waitMs, series };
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
  pauseMs?: number;
  gitDependencies?: GitDependencies;
  demo?: boolean;
  stageWork?: Partial<Record<Stage, StageWork>>;
  /** Build the real stages (Scout, Tester, Saboteur, Time Machine, report) when no stageWork is given. The CLI turns this on. */
  realStages?: boolean;
  /** Overrides for the real stages' dependencies (tests). */
  work?: Partial<Pick<WorkContext, "fileMeasures" | "runJest" | "pastBugLimit">>;
}

function makeScriptedModel(id = "scripted") {
  return functionModel({
    id,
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

interface StageAgentContext {
  delayMs: number;
  stageWork: Partial<Record<Stage, StageWork>>;
  stateDir: string;
  now: () => Date;
  failStage?: CrewOptions["failStage"];
  stageCostUsd: number;
  /** The handoff of the run each agent is working on, by agent id. The crew sets it before dispatch. */
  inputs: Map<string, string>;
  /** Thinking effort for stage agents on the real model (Claude only); unset leaves the model's default. */
  stageEffort?: string;
}

/**
 * Claude 5.x models think by default, and Omega gives a request with no effort set only 4096 output tokens, which
 * thinking can use up before any answer. An explicit effort turns on adaptive thinking with room for the answer.
 */
export const CLAUDE_EFFORT = { writer: "medium", stage: "low" } as const;

function createStageAgent(stage: Stage, model: string, ctx: StageAgentContext, localReport = false): OmegaAgent {
    const { delayMs, stageWork, stateDir, now, failStage, stageCostUsd, inputs } = ctx;
    const id = localReport ? "night-shift-report-local" : `night-shift-${stage}`;
    const stageTool = tool({
      name: `${stage}_work`,
      description: `Perform ${stage} and return its result as JSON.`,
      inputSchema: { handoff: "string" },
      // A thrown error would go back to the model, which calls the tool again (and pays again) up to its turn limit.
      // So a failure is a normal result with status "failed": the stage ends at once and the crew retries it.
      // The handoff comes from the durable run's own input, not from the model's copy of it: a model can
      // change a file name or a score while copying. The model's argument is only a fallback.
      execute: async ({ handoff }: { handoff: string }) => {
        try { return await runStage(inputs.get(id) ?? handoff); }
        catch (error) { return { status: "failed", error: error instanceof Error ? error.message : String(error) }; }
      },
    });
    const runStage = async (handoff: string): Promise<JsonObject> => {
      const data = JSON.parse(handoff) as Handoff;
      if (stageCostUsd && !(stage === "report" && data.stopped === "budget")) await appendSpend(stateDir, { at: now().toISOString(), source: "tool", item: data.item, stage, usd: stageCostUsd });
      const failedAttempts = (failStage?.item === data.item || failStage?.item === "*") && failStage.stage === stage ? (failStage.times ?? Number.POSITIVE_INFINITY) : 0;
      if (failedAttempts > 0) {
        const attempt = data.attempt ?? 1;
        if (attempt + Number(data.series ?? 0) * 3 <= failedAttempts) throw new Error("injected stage failure");
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return (await stageWork[stage]?.(data) ?? { status: "not built" }) as unknown as JsonObject;
    };
    return agent({
      id,
      name: localReport ? "Night Shift report-local" : `Night Shift ${stage}`,
      instructions: `You are the ${stage} stage. Call your one tool exactly once with the supplied handoff, then answer with its JSON result.`,
      model,
      tools: [stageTool],
      // The tool's result is the stage's answer: no second model call, and the work never runs twice.
      toolUseBehavior: "stop_on_first_tool",
      // No agent asks another: otherwise Omega offers the writer an ask_agent tool.
      askPolicy: { from: "none" },
      ...(ctx.stageEffort && model !== LOCAL_REPORT ? { reasoningEffort: ctx.stageEffort } : {}),
    });
}

function createStageAgents(model: string, ctx: StageAgentContext): OmegaAgent[] {
  return [
    // A stage with no work runs on the local provider: saying "not built" must not cost a model call.
    ...STAGES.map((stage) => createStageAgent(stage, ctx.stageWork[stage] ? model : LOCAL_REPORT, ctx)),
    createStageAgent("report", LOCAL_REPORT, ctx, true),
  ];
}

/** An error short enough for one report line: the vendor's own message when the error carries one. */
export function shortError(error: string): string {
  const message = /"message":\s*"((?:[^"\\]|\\.)*)"/.exec(error)?.[1];
  const text = (message ? `${error.slice(0, error.indexOf("[")).trim()} ${message}` : error).replace(/\s+/g, " ").trim();
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

/** A line for each item that stopped before its report stage saved one, from its last failed stage. */
async function stoppedItems(records: readonly DurableRunRecord[], stateDir: string): Promise<ItemResult[]> {
  const items = [...new Set(records.map((record) => String(record.metadata?.item ?? "")).filter(Boolean))]
    .sort((a, b) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, "")));
  const results: ItemResult[] = [];
  for (const item of items) {
    const own = records.filter((record) => record.metadata?.item === item);
    if (own.some((record) => record.metadata?.stage === "report" && stageSucceeded(record))) continue;
    const failed = own.filter((record) => record.status === "failed" || record.status === "succeeded" && !stageSucceeded(record))
      .sort((a, b) => String(a.endedAt ?? a.updatedAt).localeCompare(String(b.endedAt ?? b.updatedAt))).at(-1);
    if (!failed) continue;
    const file = scoutFile(own.find((record) => record.metadata?.stage === "scout" && stageSucceeded(record)));
    let costUsd = 0;
    for (const stage of STAGES) costUsd += await stageSpentUsd(stateDir, item, stage);
    results.push({
      item, file: file === NO_FILE ? "" : file, costUsd,
      stoppedFor: `gave up at ${String(failed.metadata?.stage ?? "unknown")}: ${shortError(failed.error ?? "stage did not finish")}`,
    });
  }
  return results;
}

function scoutFile(record: DurableRunRecord | undefined): string {
  const output = parseResult(record?.output?.toolResults?.[0]?.content);
  return output && typeof output === "object" && "file" in output && typeof output.file === "string" ? output.file : NO_FILE;
}

function parseResult(content: unknown): unknown {
  if (typeof content !== "string") return content;
  try { return JSON.parse(content) as unknown; } catch { return content; }
}

export function resultRefs(record: DurableRunRecord): Pick<TimelineEvent, keyof StageRefs> {
  const output = parseResult(record.output?.toolResults?.[0]?.content);
  const result = (typeof output === "object" && output !== null ? output : {}) as Record<string, unknown>;
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  return { tirionSession: text(result.tirionSession), sha: text(result.sha), sonarAnalysis: text(result.sonarAnalysis) };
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

export async function isLiveLockOwner(
  expectedStartTime: string | undefined,
  probe: () => void,
  details: () => Promise<ProcessDetails>,
): Promise<boolean> {
  try { probe(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  }
  try { return isCrewLockHolder(0, expectedStartTime, await details()); }
  catch { return true; }
}

async function processDetails(pid: number): Promise<ProcessDetails> {
  const [{ stdout: command }, { stdout: startTime }] = await Promise.all([
    execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "command="], { env: { ...childEnv("ps"), LC_ALL: "C", TZ: "UTC" } }),
    execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "lstart="], { env: { ...childEnv("ps"), LC_ALL: "C", TZ: "UTC" } }),
  ]);
  return { command, startTime };
}

async function isCrewProcess(pid: number, expectedStartTime?: string): Promise<boolean> {
  if (pid === process.pid) {
    if (expectedStartTime === undefined) return false;
    try { return (await processDetails(pid)).startTime.trim() === expectedStartTime.trim(); }
    catch { return true; }
  }
  return isLiveLockOwner(expectedStartTime, () => process.kill(pid, 0), () => processDetails(pid));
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
  activeRunId = undefined;
  const runsDir = options.runsDir ?? "runs";
  const stateDir = options.stateDir ?? join(runsDir, "state");
  const now = options.now ?? (() => new Date());
  const delayMs = options.delayMs ?? 20_000;
  if (delayMs < 0) throw new Error("delayMs must not be negative");
  const retryDelaysMs = options.retryDelaysMs ?? [60_000, 300_000];
  const pauseMs = options.pauseMs ?? 900_000;
  if (retryDelaysMs.some((delay) => delay < 0) || pauseMs < 0) throw new Error("retryDelaysMs and pauseMs must not be negative");
  const started = await loadStartTime(join(stateDir, "start-time"), now);
  const runDir = runDirFor(runsDir, started);
  const logTorn = (count: number) => appendTimelineEvent(runDir, { agent: "crew", step: "budget", note: `counted ${count} torn spend line(s) at maxCallUsd` }, now);
  await cleanStaleLockTemps(stateDir);
  const lockPath = await acquireCrewLock(stateDir, runDir, now);
  const gitDeps = options.gitDependencies ?? defaultGitDependencies;
  // Demo and scripted runs are not a night.
  const realRun = !options.demo && options.config.model !== "scripted";
  // Set once the stages exist: a real night always ends with a morning report, even when every stage gave up.
  let finalReport: (() => Promise<void>) | undefined;
  try {
  if (realRun) {
    // A kill during a run-log commit leaves a lock that would block every later publish.
    const note = (text: string) => appendTimelineEvent(runDir, { agent: "crew", step: "cleanup", note: text }, now);
    try {
      if (await removeStaleIndexLock(dirname(dirname(resolve(runDir))), gitDeps)) await note("removed stale .git/index.lock in the crew repo");
    } catch (error) {
      await note(`could not remove the crew repo's index.lock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const store = new FileDurableRunStore(join(stateDir, "runs.json"));
  const crashPath = join(stateDir, "last-crash");
  const [crashRunId, crashId] = (await readFile(crashPath, "utf8").catch(() => "")).split("\n");
  const startupOverBudget = overBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), options.config);
  assertModelPriced(options.config.model);
  const claude = isClaudeModel(options.config.model);
  // On Claude, no hosted web tools and no server-side context editing: each request is one self-contained job.
  const model = options.config.model === "scripted" ? makeScriptedModel()
    : createProviderFromModel(options.config.model, claude ? { providerDefaults: { serverTools: false, contextManagement: false } } : undefined);
  const spendContext = { item: "-", stage: "-" };
  const reportProvider = makeScriptedModel(LOCAL_REPORT);
  const target = resolve(options.config.targetRepoPath);
  let outsideUntrackedLogged = false;
  // GitHub's push times show the log was written during the night.
  let publishedAt = started.getTime();
  const publishIfDue = async (): Promise<void> => {
    if (!realRun || now().getTime() - publishedAt < PUBLISH_INTERVAL_MS) return;
    publishedAt = now().getTime();
    await publishRunLog(runDir, now, gitDeps.exec);
  };
  const itemBranch = (item: string) => `night-shift/${nightItemId(started, item)}`;
  const prepare = (item: string, sha: string | undefined, fetch: boolean) => prepareItem(target, options.config, itemBranch(item), sha, { fetch }, {
    ...gitDeps,
    prepared: async (branch, value) => {
      await gitDeps.prepared?.(branch, value);
      await appendTimelineEvent(runDir, { agent: "crew", step: "git", sha: value, note: `prepared ${branch} at ${value}` }, now);
    },
    untrackedOutside: async (paths) => {
      if (outsideUntrackedLogged) return;
      outsideUntrackedLogged = true;
      await appendTimelineEvent(runDir, { agent: "crew", step: "git", note: `ignoring untracked files outside src/ and test/: ${paths.join(", ")}` }, now);
    },
    fetchRetry: async (waitMs, error) => {
      if (now().getTime() - started.getTime() + waitMs >= maxTime) throw new HoursCapReached();
      await appendTimelineEvent(runDir, { agent: "crew", step: "git", note: `git fetch failed: ${error instanceof Error ? error.message : String(error)}; retrying in ${waitMs / 1000}s` }, now);
    },
  });
  let configError: ConfigLoadError | undefined;
  const provider = options.config.model === "scripted" ? model : guardModelProvider(model, stateDir, options.config, logTorn, {
    onSettle: modelSpendHook(stateDir, () => spendContext),
    onConfigError: (error) => { configError = error; },
  });
  // A scripted night has no model to write tests with, so its stages report "not built".
  let writeText: ((prompt: string) => Promise<string>) | undefined;
  const stageWork = options.stageWork ?? (options.config.model === "scripted" || !options.realStages ? {} : buildStageWork({
    config: options.config, target, stateDir, runDir, publicId: (item) => nightItemId(started, item), ...options.work,
    write: (prompt) => {
      if (!writeText) throw new Error("the writer model is not ready");
      return writeText(prompt);
    },
  }));
  const stopFor = async (error: ConfigLoadError): Promise<ConfigLoadError> => {
    await appendTimelineEvent(runDir, { agent: "crew", step: "model", note: `stopped: ${shortError(error.message)}` }, now);
    return error;
  };
  if (realRun && stageWork.report) finalReport = async () => {
    const stopped = await stoppedItems(await store.list(), stateDir);
    await writeNightReport(runDir, stopped, macSay);
    if (stopped.length) await appendTimelineEvent(runDir, { agent: "report", step: "report", note: `morning report written without a model; ${stopped.length} item(s) stopped before their report` }, now);
  };
  const stageInputs = new Map<string, string>();
  const agents = createStageAgents(model.id, {
    delayMs: options.config.model === "scripted" ? delayMs : 0, stageWork, stateDir, now,
    failStage: options.failStage, stageCostUsd: options.stageCostUsd ?? 0, inputs: stageInputs,
    stageEffort: claude ? CLAUDE_EFFORT.stage : undefined,
  });
  const writer = agent({ id: WRITER, name: "Night Shift writer", model: model.id, instructions: "You write and repair Jest test files in TypeScript. Follow the rules in each request exactly and answer with one ts code block.", tools: [], askPolicy: { from: "none" }, ...(claude ? { reasoningEffort: CLAUDE_EFFORT.writer } : {}) });
  const app = createOmega({ providers: [provider, reportProvider], agents: [...agents, writer], journal: false });
  // Runs inside a stage, so the budget guard counts it against that stage.
  writeText = async (prompt) => {
    await assertCallBudget(stateDir, options.config, logTorn);
    return String((await app.run(WRITER, prompt)).content ?? "");
  };
  const controller = new DurableRunController({ runtime: app.runtime, store });
  const maxTime = options.config.hours * 60 * 60 * 1000;
  const rows = buildReceipt(await store.list());
  const receipt = formatReceipt(rows);
  console.log(receipt);
  await appendTimelineEvent(runDir, { agent: "crew", step: "resume", note: receipt.split("\n").at(-1) }, now);

  assertTargetRepo(target);
  const removedLock = await removeStaleIndexLock(target, gitDeps);
  if (removedLock) await appendTimelineEvent(runDir, { agent: "crew", step: "cleanup", note: "removed stale .git/index.lock" }, now);
  const resumed = resumedStageNames(rows);
  const storedAtStartup = await store.list();
  const pendingItems = new Set(storedAtStartup.map((record) => record.metadata?.item).filter((item): item is string => typeof item === "string" && itemHasPendingWork(storedAtStartup, item)));
  for (const item of pendingItems) await prepare(item, lastSucceededSha(storedAtStartup.filter((record) => record.metadata?.item === item)), false);
  if (resumed.length) await appendTimelineEvent(runDir, { agent: "crew", step: "cleanup", note: `restored interrupted work: ${resumed.join(", ")}` }, now);
  if (startupOverBudget) {
    for (const record of await store.list()) {
      if (record.status !== "running" && record.status !== "queued") continue;
      if (record.metadata?.stage !== "report") await controller.cancel(record.id, "stopped: budget");
      else if (record.agent.model !== LOCAL_REPORT) await controller.cancel(record.id, REPORT_MOVED);
    }
    const budgetReceipt = formatReceipt(buildReceipt(await store.list()));
    console.log(budgetReceipt);
    await appendTimelineEvent(runDir, { agent: "crew", step: "resume", note: budgetReceipt.split("\n").at(-1) }, now);
  }
  const unfinished = (await store.list()).find((record) => record.status === "running" || record.status === "queued");
  if (unfinished) Object.assign(spendContext, { item: String(unfinished.metadata?.item ?? "-"), stage: String(unfinished.metadata?.stage ?? "-") });
  const crashed = (await store.list()).find((record) => record.id === crashRunId && (record.status === "running" || record.status === "queued"));
  // Budget cancellations are terminal and do not consume crash recoveries.
  if (crashed && !crashed.error?.startsWith("stopped: budget") && !(crashId && crashed.metadata?.lastCrashId === crashId)) {
    const recoveries = Number(crashed.metadata?.recoveries ?? 0) + 1;
    const metadata = { ...crashed.metadata, recoveries, ...(crashId ? { lastCrashId: crashId } : {}) };
    if (recoveries >= 2) {
      await appendTimelineEvent(runDir, { agent: String(crashed.metadata?.stage ?? "crew"), step: "recovery", note: `failed ${crashed.id}: crashed the crew twice` }, now);
      await store.update(crashed.id, { status: "failed", error: "crashed the crew twice", metadata });
    } else await store.update(crashed.id, { metadata });
  }
  // Removed only once the count is stored, so a kill before this line cannot lose the crash.
  await rm(crashPath, { force: true });
  const completionNote = async (record: DurableRunRecord, item: string, stage: string, total: number): Promise<string> => {
    if (stageStatus(record) === "not built") return `${stage}: not built`;
    const attempt = Number(record.metadata?.attempt ?? 1);
    const moved = record.metadata?.reportModel === LOCAL_REPORT;
    const local = moved ? `; report written by the local template (no model) (budget stop), not ${options.config.model}` : "";
    // A report moved to the local model is not a retry, so it shows no attempt number.
    return `handoff ${item}: ${stage} complete${attempt > 1 && !moved ? ` (attempt ${attempt}/3)` : ""}${local}; cost $${(await stageSpentUsd(stateDir, item, stage)).toFixed(2)}, total $${total.toFixed(2)}`;
  };
  const interrupted = (await store.list()).find((record) => record.status === "running" || record.status === "queued");
  if (interrupted && Number(interrupted.metadata?.recoveries ?? 0) < 2 && (!overBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), options.config) || interrupted.metadata?.stage === "report")) {
    // Left set if this throws, so the crash handler can name the run.
    activeRunId = interrupted.id;
    await new DurableRunWorker({ controller, workerId: options.workerId ?? "night-shift-worker", maxRuns: 1, idleTimeoutMs: 50, recoverStaleAfterMs: 1 }).run();
    activeRunId = undefined;
    if (configError) throw await stopFor(configError);
    let recovered = (await store.list()).find((record) => record.id === interrupted.id);
    if (recovered?.status === "succeeded" && !stageSucceeded(recovered)) recovered = await store.update(recovered.id, { status: "failed", error: "stage did not return exactly one successful tool result" });
    else if (recovered && stageSucceeded(recovered) && stageStatus(recovered) !== "no more files") {
      const item = String(recovered.metadata?.item ?? "-");
      const stage = String(recovered.metadata?.stage ?? "unknown");

      const handoff = JSON.parse(recovered.input.input as string) as Handoff;
      await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(handoff.file), ...resultRefs(recovered), note: await completionNote(recovered, item, stage, await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd)) }, now);
      await publishIfDue();
    }
  }

  let budgetLogged = false;
  const logBudget = async (spent: number, refused?: DurableRunRecord): Promise<void> => {
    if (budgetLogged) return;
    budgetLogged = true;
    // Under budget, only the refused run says why the night stopped.
    const reason = overBudget(spent, options.config) ? undefined : /^stopped: budget \((.*)\)$/s.exec(refused?.error ?? "")?.[1];
    await appendTimelineEvent(runDir, { agent: "crew", step: "budget", note: `stopped: budget ($${spent.toFixed(2)} of $${options.config.budgetUsd.toFixed(2)})${reason ? `: ${reason}` : ""}` }, now);
  };
  const logFiles = (note: string) => appendTimelineEvent(runDir, { agent: "crew", step: "files", note }, now);
  let itemNo = 1;
  itemLoop: for (; itemNo <= options.config.maxFiles; itemNo += 1) {
    const item = `item-${itemNo}`;
    if (now().getTime() - started.getTime() >= maxTime) {
      const spentOut = overBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), options.config);
      const next = nextWork(await store.list(), options.config.maxFiles, spentOut);
      if (next) await appendTimelineEvent(runDir, { agent: "crew", step: "hours", note: `stopped: hours cap reached before ${next.stage} of ${next.item}` }, now);
      break;
    }
    let records = await store.list();
    const itemRecords = records.filter((record) => record.metadata?.item === item);
    const itemStartSpent = await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd);
    const itemOverBudget = overBudget(itemStartSpent, options.config);
    if (!itemOverBudget) {
      try { await prepare(item, lastSucceededSha(itemRecords), itemRecords.length === 0); }
      catch (error) {
        if (!(error instanceof HoursCapReached)) throw error;
        await appendTimelineEvent(runDir, { agent: "crew", step: "hours", note: `stopped: hours cap reached before ${STAGES[0]} of ${item}` }, now);
        break;
      }
    }
    if (itemOverBudget && itemRecords.length === 0) await logBudget(itemStartSpent);
    const pendingPause = itemRecords.find((record) => record.metadata?.pausedRetry === true && record.metadata?.pauseConsumed !== true);
    if (pendingPause && !overBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), options.config)) {
      const pause = sameFailurePause(records, item, pendingPause.error ?? "unknown error", now().getTime(), pauseMs);
      if (pause.kind === "pause") {
        const elapsed = now().getTime() - started.getTime();
        if (!pauseFitsHours(elapsed, pause.waitMs, maxTime)) {
          await appendTimelineEvent(runDir, { agent: "crew", step: "retry", note: "stopped: hours cap reached before same-failure pause" }, now);
          break itemLoop;
        }
        await new Promise((resolve) => setTimeout(resolve, pause.waitMs));
        await store.update(pause.recordId, { metadata: { ...pendingPause.metadata, pausedRetry: true, pauseConsumed: true } });
      }
    }
    const failed = itemRecords.find(isGivenUp);
    if (failed) {
      if (!failed.metadata?.gaveUpLogged) {
        const stage = String(failed.metadata?.stage ?? "unknown");
        const input = JSON.parse(failed.input.input as string) as Handoff;
        await store.update(failed.id, { status: "failed", metadata: { ...failed.metadata, gaveUp: true, gaveUpLogged: true } });
        await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(input.file), note: `gave up ${item} at ${stage} after 3/3 attempts: ${failed.error ?? "unknown error"}` }, now);
      }
      const end = endOfWork(itemRecords, item);
      if (end) {
        await logFiles(end);
        break;
      }
      // A restart between giving up and the report: go on to the report stage (the loop below skips the rest).
      const reportDone = itemRecords.some((record) => record.metadata?.stage === "report" && stageSucceeded(record));
      const failedAfterScout = failed.metadata?.stage !== "scout" && failed.metadata?.stage !== "report";
      if (!stageWork.report || reportDone || !failedAfterScout) continue;
    }
    let file = scoutFile(itemRecords.find((record) => record.metadata?.stage === "scout" && stageSucceeded(record)));
    let budgetStopped = overBudget(itemStartSpent, options.config);
    // A stored budget stop holds after a restart, even if spend.jsonl now reads under budget.
    if (itemRecords.some(stoppedForBudget)) {
      budgetStopped = true;
      await logBudget(itemStartSpent, itemRecords.find((record) => record.error?.startsWith("stopped: budget (")));
    }
    let failure: Handoff["failed"];
    for (const stage of STAGES) {
      records = await store.list();
      if (stage !== "scout" && endOfWork(records, item) === "no more files") break;
      const spent = await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd);
      if (overBudget(spent, options.config)) {
        budgetStopped = true;
        await logBudget(spent);
      }
      if (budgetStopped && stage !== "report") continue;
      if (failure && stage !== "report") continue;
      const succeeded = records.filter((record) => record.metadata?.item === item && stageSucceeded(record));
      if (succeeded.some((record) => record.metadata?.stage === stage)) continue;
      if (now().getTime() - started.getTime() >= maxTime) {
        await appendTimelineEvent(runDir, { agent: "crew", step: "hours", file: shownFile(file), note: `stopped: hours cap reached before ${stage} of ${item}` }, now);
        break itemLoop;
      }
      const previous = STAGES.slice(0, STAGES.indexOf(stage)).flatMap((prior) => {
        const record = succeeded.find((entry) => entry.metadata?.stage === prior);
        // The tool's own result, not the model's retelling of it.
        return record ? [{ stage: prior, output: parseResult(record.output?.toolResults?.[0]?.content) }] : [];
      });
      Object.assign(spendContext, { item, stage });
      let stageRun: DurableRunRecord | undefined;
      while (true) {
        const stageRecords = await store.list();
        const decision = nextAttempt(stageRecords, item, stage, retryDelaysMs, now().getTime(), budgetStopped && stage !== "report");
        if (decision.kind === "budget") {
          budgetStopped = true;
          await logBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd));
          break;
        }
        if (decision.kind === "done") {
          stageRun = stageRecords.filter((record) => record.metadata?.item === item && record.metadata?.stage === stage && stageSucceeded(record)).at(-1);
          break;
        }
        if (overBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), options.config) && stage !== "report") {
          budgetStopped = true;
          await logBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd));
          break;
        }
        if (decision.kind === "gaveUp") {
          const prior = (await store.list()).filter((record) => record.metadata?.item === item && record.metadata?.stage === stage).at(-1);
          const reason = decision.reason;
          const pause = sameFailurePause(await store.list(), item, reason, now().getTime(), pauseMs);
          if (!prior?.metadata?.gaveUpLogged) {
            if (prior) await store.update(prior.id, {
              status: "failed",
              error: reason,
              metadata: { ...prior.metadata, gaveUp: true, gaveUpLogged: true, ...(pause.kind === "pause" ? { pausedRetry: true, pauseStartedAt: prior.endedAt ?? prior.updatedAt } : {}) },
            });
            if (pause.kind === "pause") {
              if (!pauseFitsHours(now().getTime() - started.getTime(), pause.waitMs, maxTime)) {
                await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: "stopped: hours cap reached before same-failure pause" }, now);
                break itemLoop;
              }
              await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `pausing 15 min: same failure twice (${reason})` }, now);
              await new Promise((resolve) => setTimeout(resolve, pause.waitMs));
              await store.update(prior!.id, { metadata: { ...prior!.metadata, gaveUp: true, gaveUpLogged: true, pausedRetry: true, pauseConsumed: true, pauseStartedAt: prior!.endedAt ?? prior!.updatedAt } });
              continue;
            }
            await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `gave up ${item} at ${stage} after 3/3 attempts: ${reason}` }, now);
          }
          break;
        }
        const elapsed = now().getTime() - started.getTime();
        if (elapsed + decision.waitMs >= maxTime && stage !== "report") {
          await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `stopped: hours cap reached before attempt ${decision.attempt}/3 of ${stage}` }, now);
          break itemLoop;
        }
        if (decision.waitMs) {
          await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `waiting ${Math.ceil(decision.waitMs / 1000)}s more before attempt ${decision.attempt}/3` }, now);
          await new Promise((resolve) => setTimeout(resolve, decision.waitMs));
        }
        const retryableEdit = stage === "test" || stage === "sabotage" || stage === "fix";
        if (retryableEdit && (decision.attempt >= 2 || decision.series >= 1)) {
          await prepare(item, lastSucceededSha(await store.list().then((all) => all.filter((record) => record.metadata?.item === item))), false);
        }
        const local = stage === "report" && budgetStopped;
        const selectedAgent = local ? agents.at(-1)! : agents[STAGES.indexOf(stage)]!;
        const reportModel = local ? LOCAL_REPORT : undefined;
        const isThisRun = (run: DurableRunRecord): boolean => run.metadata?.item === item && run.metadata?.stage === stage && run.metadata?.attempt === decision.attempt && Number(run.metadata?.series ?? 0) === decision.series && run.metadata?.reportModel === reportModel;
        const handoff: Handoff = { item, file, previous, attempt: decision.attempt, series: decision.series, ...(local ? { stopped: "budget" as const } : {}), ...(failure ? { failed: failure } : {}) };
        if (stage !== "report") await assertCallBudget(stateDir, options.config, logTorn);
        const submitted = await controller.submitIfAbsent(
          selectedAgent.spec,
          { input: JSON.stringify(handoff) },
          (runs) => runs.some(isThisRun),
          { metadata: { item, stage, attempt: decision.attempt, series: decision.series, ...(reportModel ? { reportModel } : {}) } },
        );
        const exactRun = submitted ?? (await store.list()).find(isThisRun);
        if (exactRun && !stageSucceeded(exactRun) && exactRun.status !== "failed") {
          activeRunId = exactRun.id;
          stageInputs.set(selectedAgent.spec.id, String(exactRun.input.input));
          try { await controller.dispatch(exactRun.id); }
          catch (error) {
            // Any other error leaves activeRunId set for the crash handler.
            if (!(error instanceof DurableRunClaimError)) throw error;
            await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `could not claim ${exactRun.id}: ${error.message}` }, now);
          }
          activeRunId = undefined;
          if (configError) throw await stopFor(configError);
        }
        stageRun = (await store.list()).find(isThisRun);
        if (stageRun?.status === "succeeded" && !stageSucceeded(stageRun)) {
          stageRun = await store.update(stageRun.id, { status: "failed", error: stageError(stageRun) });
        }
        if (stageRun && stoppedForBudget(stageRun)) {
          budgetStopped = true;
          await logBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), stageRun);
          continue;
        }
        if (stageRun?.status === "failed") {
          if (decision.attempt < 3) await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `attempt ${decision.attempt}/3 of ${stage} failed: ${stageRun.error ?? "unknown error"}; attempt ${decision.attempt + 1}/3 in ${Math.ceil((retryDelaysMs[decision.attempt - 1] ?? 0) / 1000)}s` }, now);
          await publishIfDue();
          continue;
        }
        if (stageRun?.status !== "succeeded") {
          const reason = stageRun ? `stage ended with status ${stageRun.status}` : "stage run missing";
          await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), note: `gave up: ${stage}: ${reason}` }, now);
          if (stageRun) await store.update(stageRun.id, {
            status: "failed",
            error: reason,
            metadata: { ...stageRun.metadata, gaveUp: true, gaveUpLogged: true },
          });
          break;
        }
      }
      if (budgetStopped && stage !== "report") continue;
      if (!stageRun || !stageSucceeded(stageRun)) {
        // With a real report stage, an item that gave up after Scout still gets its line in the morning report.
        if (!stageWork.report || stage === "scout" || stage === "report" || file === NO_FILE) break;
        failure ??= { stage, error: stageRun?.error ?? "stage did not finish" };
        continue;
      }
      if (stage === "scout") {
        if (stageStatus(stageRun) === "no more files") break;
        file = scoutFile(stageRun);
      }
      const totalAfterStage = await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd);
      await appendTimelineEvent(runDir, { agent: stage, step: stage, file: shownFile(file), ...resultRefs(stageRun), note: await completionNote(stageRun, item, stage, totalAfterStage) }, now);
      await publishIfDue();
      if (overBudget(totalAfterStage, options.config)) {
        budgetStopped = true;
        await logBudget(totalAfterStage);
      }
    }
    const end = endOfWork(await store.list(), item);
    if (end) {
      await logFiles(end);
      break;
    }
    if (budgetStopped || overBudget(await nightSpentUsd(stateDir, logTorn, options.config.maxCallUsd), options.config)) return;
  }
  if (itemNo > options.config.maxFiles) await logFiles("stopped: maxFiles reached");
  } finally {
    // The last lines of the night, however it ended. A failure here must not replace the run's own error.
    if (finalReport) await finalReport().catch((error) => console.error(`Could not write the morning report: ${error instanceof Error ? error.message : String(error)}`));
    if (realRun) await publishRunLog(runDir, now, gitDeps.exec).catch((error) => console.error(`Could not publish the run log: ${error instanceof Error ? error.message : String(error)}`));
    const owner = await readFile(lockPath, "utf8").catch(() => "");
    let ownerPid: number | undefined;
    try { ownerPid = (JSON.parse(owner) as { pid?: number }).pid; } catch { /* lock was replaced */ }
    if (ownerPid === process.pid) await rm(lockPath, { force: true });
    await removeOwnLockTemps(stateDir);
  }
}
