import { execFile, spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { NightshiftConfig } from "./config.js";
import { appendSpend, appendUnpricedSpend, assertCallBudget } from "./crew/budget.js";
import { childEnv } from "./crew/child-env.js";
import { redact } from "./log/redact.js";
import { appendTimelineEvent } from "./log/timeline.js";

const MIN_CALL_MS = 60_000; // Less than this left before tirionUntil counts as past it.
const FIRST_WAIT_MS = 5 * 60_000;
const NEXT_WAIT_MS = 15 * 60_000;
const OWN_TIMEOUT_SLACK_MS = 30_000; // Tirion's --timeout gets to fire first.
const KILL_GRACE_MS = 10_000;
const RATE_LIMIT = /rate.?limit|quota|usage limit|too many requests|\b429\b/i;
const SESSION_LINE = /^tirion: session (sess_[\w-]+)\r?\n/m;
const APPROVAL_ERROR = "non-interactive prompt requested permission";
const APPROVAL_PROMPT = "Your last command needed an approval that nobody can give, so the run stopped. Continue the same task without it: use your own file tools and plain single commands.";
const MAX_APPROVAL_RESUMES = 2;
const LEFTOVER_POLL_MS = 100;
const LEFTOVER_POLLS = 100; // 10 s in total.

export type TirionRequest = {
  cwd: string;
  item: string;
  stage: string;
  durableRunId: string;
  timeoutSec?: number;
  resume?: string;
  mode?: string;
} & (
  | { prompt: string; promptFile?: never; prompts?: never }
  | { promptFile: string; prompt?: never; prompts?: never }
  /** Run in order in one session, each passed as written (so a slash command stays one); the answer is the last one's. */
  | { prompts: string[]; prompt?: never; promptFile?: never }
);

/** The part of `process` that keeps a child from outliving the crew. */
export interface SignalHost {
  pid: number;
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
  kill(pid: number, signal: NodeJS.Signals): unknown;
}

export interface TirionDependencies {
  config: Pick<NightshiftConfig, "tirionProvider" | "tirionModel" | "tirionUntil" | "budgetUsd" | "maxCallUsd" | "hours">;
  stateDir: string;
  runDir: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  spawn?: typeof nodeSpawn;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  host?: SignalHost;
  killGraceMs?: number;
  /** A running process's command line. */
  commandOf?: (pid: number) => Promise<string>;
}

export interface TirionResult { sessionId: string; text: string; model: string; usd: number }

interface Micros { estimated: number; covered: number }

export interface TirionSessionLine {
  durableRunId: string;
  item: string;
  stage: string;
  sessionId: string;
  at: string;
  /** The session's cost so far, as recorded in spend.jsonl. */
  total?: Micros;
}

interface Answer {
  outcome?: { status?: string };
  session_id?: string;
  final_text?: string;
  error?: unknown;
  provider?: string;
  effective_model?: string;
  usage?: { turn?: unknown; session?: unknown };
}

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  sessionId?: string;
  timedOut: boolean;
}

function readSessions(stateDir: string): TirionSessionLine[] {
  let text: string;
  try { text = readFileSync(join(stateDir, "tirion-sessions.jsonl"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").flatMap((line) => {
    try {
      const entry = JSON.parse(line) as TirionSessionLine | null;
      return typeof entry?.sessionId === "string" ? [entry] : [];
    } catch { return []; }
  });
}

// Synchronous: the line must be on disk before anything else happens, so a kill cannot lose the session.
function appendSession(stateDir: string, entry: TirionSessionLine): void {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, "tirion-sessions.jsonl");
  let text = "";
  try { text = readFileSync(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  appendFileSync(path, `${text && !text.endsWith("\n") ? "\n" : ""}${JSON.stringify(entry)}\n`);
}

export function findTirionSession(stateDir: string, durableRunId: string): string | undefined {
  return readSessions(stateDir).filter((entry) => entry.durableRunId === durableRunId).at(-1)?.sessionId;
}

function micros(usage: unknown): Micros | undefined {
  const value = (usage ?? {}) as Record<string, unknown>;
  const estimated = value.estimated_usd_micros;
  const covered = value.subscription_covered_usd_micros ?? 0;
  return typeof estimated === "number" && Number.isFinite(estimated) && typeof covered === "number" && Number.isFinite(covered)
    ? { estimated, covered } : undefined;
}

/** Writes the call's one spend line and returns the dollars counted against the budget. */
async function recordSpend(deps: TirionDependencies, line: TirionSessionLine | Omit<TirionSessionLine, "sessionId">, resumed: boolean, answer: Answer | undefined): Promise<number> {
  const { item, stage, at } = line;
  const sessionId = "sessionId" in line ? line.sessionId : undefined;
  const session = micros(answer?.usage?.session);
  // usage.session covers every call of the session, so a resumed one is charged only what is new.
  const prior = resumed && sessionId ? readSessions(deps.stateDir).filter((entry) => entry.sessionId === sessionId && entry.total).at(-1)?.total : undefined;
  let charge = session;
  if (prior) charge = session && { estimated: session.estimated - prior.estimated, covered: session.covered - prior.covered };
  else if (resumed) charge = micros(answer?.usage?.turn);
  if (!charge) {
    await appendUnpricedSpend(deps.stateDir, { at, source: "tool", item, stage });
    return 0;
  }
  const usd = Math.max(0, charge.estimated - charge.covered) / 1e6;
  await appendSpend(deps.stateDir, { at, source: "tool", item, stage, usd, coveredUsd: Math.max(0, charge.covered) / 1e6 });
  if (session && sessionId) appendSession(deps.stateDir, { ...line, sessionId, total: session });
  return usd;
}

/**
 * Kills the child when the crew is told to stop, then lets the signal end the crew.
 * The child stays in the crew's process group.
 */
function guardChild(host: SignalHost, kill: () => void, killNow: () => void) {
  let received: NodeJS.Signals | undefined;
  const listeners = (["SIGINT", "SIGTERM"] as const).map((name) => [name, () => { received = name; kill(); }] as const);
  for (const [name, listener] of listeners) host.on(name, listener);
  host.on("exit", killNow);
  return {
    received: () => received,
    release: () => {
      for (const [name, listener] of listeners) host.removeListener(name, listener);
      host.removeListener("exit", killNow);
      if (received) host.kill(host.pid, received);
    },
  };
}

/** Collects stderr and reports the session id as soon as its whole line has arrived. */
function watchStderr(stream: NodeJS.ReadableStream, onSession: (sessionId: string) => void) {
  let text = "";
  let sessionId: string | undefined;
  stream.setEncoding("utf8").on("data", (chunk: string) => {
    text += chunk;
    if (sessionId) {
      text = text.slice(-4000);
      return;
    }
    sessionId = SESSION_LINE.exec(text)?.[1];
    if (sessionId) onSession(sessionId);
  });
  return () => ({ stderr: text, sessionId });
}

// The running child's pid, so a restarted crew can stop a tirion that outlived a killed one.
const pidFile = (stateDir: string) => join(stateDir, "tirion.pid");

async function psCommand(pid: number): Promise<string> {
  return (await promisify(execFile)("ps", ["-ww", "-o", "command=", "-p", String(pid)], { env: childEnv("ps") })).stdout;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Kills the tirion a killed crew left behind, so two never work on one session. */
async function stopLeftover(deps: TirionDependencies, stage: string, sleep: (ms: number) => Promise<void>, now: () => Date): Promise<void> {
  const path = pidFile(deps.stateDir);
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return;
  // 0 and negative numbers would signal whole process groups.
  const pid = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  if (pid > 1 && isAlive(pid)) {
    const command = await (deps.commandOf ?? psCommand)(pid).catch((error: unknown) => {
      // Still alive but unidentified: neither kill it nor start a second tirion beside it.
      if (isAlive(pid)) throw error;
      return "";
    });
    // The pid may belong to another program by now; only a headless tirion is killed.
    if (command.includes("tirion") && command.includes("--format result-json")) {
      try { process.kill(pid, "SIGKILL"); }
      catch (error) { if (isAlive(pid)) throw error; }
      for (let poll = 0; isAlive(pid); poll += 1) {
        if (poll === LEFTOVER_POLLS) throw new Error(`a leftover tirion (pid ${pid}) did not stop`);
        await sleep(LEFTOVER_POLL_MS);
      }
      await appendTimelineEvent(deps.runDir, { agent: stage, step: stage, note: `stopped a leftover tirion (pid ${pid})` }, now);
    }
  }
  await rm(path, { force: true });
}

function startChild(deps: TirionDependencies, args: string[], cwd: string, timerMs: number, onSession: (sessionId: string) => void) {
  const env = {
    ...childEnv("tirion", deps.env ?? process.env, args),
    TIRION_BUILD_PROVIDER_PROFILE: deps.config.tirionProvider,
    TIRION_BUILD_BASE_MODEL: deps.config.tirionModel,
  };
  const child = (deps.spawn ?? nodeSpawn)("tirion", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const graceMs = deps.killGraceMs ?? KILL_GRACE_MS;
  const timers: NodeJS.Timeout[] = [];
  let stopping = false;
  const killNow = () => { child.kill("SIGKILL"); };
  const kill = () => {
    if (stopping) return;
    stopping = true;
    child.kill("SIGTERM");
    timers.push(setTimeout(killNow, graceMs));
  };
  const done = new Promise<ChildResult>((resolveDone, reject) => {
    let stdout = "";
    let timedOut = false;
    let failure: unknown;
    timers.push(setTimeout(() => { timedOut = true; kill(); }, timerMs));
    deps.signal?.addEventListener("abort", kill, { once: true });
    const cleanup = () => {
      for (const timer of timers) clearTimeout(timer);
      deps.signal?.removeEventListener("abort", kill);
    };
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    const seen = watchStderr(child.stderr!, (sessionId) => {
      try { onSession(sessionId); }
      catch (error) { failure = error; kill(); }
    });
    child.on("error", (error) => { failure = error; });
    child.on("exit", () => { rmSync(pidFile(deps.stateDir), { force: true }); });
    if (child.pid !== undefined) {
      try {
        mkdirSync(deps.stateDir, { recursive: true });
        writeFileSync(pidFile(deps.stateDir), String(child.pid));
      } catch (error) { failure = error; kill(); }
    }
    // A grandchild holding the pipes open must not stall the night.
    child.on("exit", () => { timers.push(setTimeout(() => { child.stdout!.destroy(); child.stderr!.destroy(); }, graceMs)); });
    child.on("close", (code, signal) => {
      cleanup();
      if (failure) reject(failure instanceof Error ? failure : new Error(String(failure)));
      else resolveDone({ code, signal, stdout, ...seen(), timedOut });
    });
  });
  return { child, done, kill, killNow };
}

function parseAnswer(stdout: string): Answer | undefined {
  try {
    const value = JSON.parse(stdout) as unknown;
    return typeof value === "object" && value !== null ? value as Answer : undefined;
  } catch { return undefined; }
}

function errorText(answer: Answer | undefined, stderr: string): string {
  if (answer?.error) return typeof answer.error === "string" ? answer.error : JSON.stringify(answer.error);
  return stderr.replace(SESSION_LINE, "").trim();
}

function shortError(text: string): string {
  // Redacted before it is cut, so half a secret cannot survive.
  return redact(text).slice(-500);
}

async function hoursEndMs(deps: TirionDependencies): Promise<number> {
  const stored = await readFile(join(deps.stateDir, "start-time"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const started = Date.parse(stored);
  return Number.isFinite(started) ? started + deps.config.hours * 3_600_000 : Number.POSITIVE_INFINITY;
}

async function writePrompt(request: { item: string; stage: string; prompt?: string; promptFile?: string }, stateDir: string): Promise<string> {
  if (request.prompt === undefined) return resolve(request.promptFile!);
  const dir = join(stateDir, "prompts");
  await mkdir(dir, { recursive: true });
  const path = resolve(dir, `${request.item}-${request.stage}-${randomUUID()}.md`);
  await writeFile(path, request.prompt);
  return path;
}

interface CallResult {
  result: ChildResult;
  answer?: Answer;
  sessionId?: string;
  usd: number;
  timeoutSec: number;
}

/** One tirion process: budget and deadline checks, the run itself, and its spend line. */
async function callTirion(request: TirionRequest, deps: TirionDependencies, prompts: string[], resume: string | undefined, sleep: (ms: number) => Promise<void>, now: () => Date): Promise<CallResult> {
  await stopLeftover(deps, request.stage, sleep, now);
  await assertCallBudget(deps.stateDir, deps.config);
  deps.signal?.throwIfAborted();
  const remainingMs = Date.parse(deps.config.tirionUntil) - now().getTime();
  // Written so that an unreadable tirionUntil refuses too.
  if (!(remainingMs >= MIN_CALL_MS)) throw new Error(`tirion not allowed after ${deps.config.tirionUntil}`);
  const timeoutSec = Math.min(request.timeoutSec ?? 900, Math.floor(remainingMs / 1000));
  const cwd = resolve(request.cwd);
  const args = [
    ...(resume ? ["--resume", resume] : []),
    ...prompts.flatMap((prompt) => ["--prompt", prompt]),
    "--format", "result-json",
    "--access", "workspace",
    "--prompt-permission-mode", "fail-on-ask",
    "--timeout", String(timeoutSec),
    "--cd", cwd,
    ...(request.mode ? ["--mode", request.mode] : []),
  ];
  const { durableRunId, item, stage } = request;
  const line = () => ({ durableRunId, item, stage, at: now().toISOString() });
  const timerMs = Math.min(timeoutSec * 1000 + OWN_TIMEOUT_SLACK_MS, remainingMs - (deps.killGraceMs ?? KILL_GRACE_MS));
  // A fresh session has cost nothing yet: if this call is killed, resuming it charges the whole session.
  const fresh = resume ? {} : { total: { estimated: 0, covered: 0 } };
  const running = startChild(deps, args, cwd, timerMs, (sessionId) => appendSession(deps.stateDir, { ...line(), sessionId, ...fresh }));
  const guard = guardChild(deps.host ?? process, running.kill, running.killNow);
  try {
    let result: ChildResult;
    try { result = await running.done; }
    catch (error) {
      // No pid: tirion never started, so there is nothing to charge.
      if (running.child.pid !== undefined) await recordSpend(deps, line(), resume !== undefined, undefined);
      throw new Error(`tirion could not run: ${shortError(error instanceof Error ? error.message : String(error))}`);
    }
    const answer = parseAnswer(result.stdout);
    const sessionId = answer?.session_id ?? result.sessionId ?? resume;
    const usd = await recordSpend(deps, { ...line(), ...(sessionId ? { sessionId } : {}) }, resume !== undefined, answer);
    const stopped = guard.received();
    if (stopped) throw new Error(`tirion stopped by ${stopped}`);
    return { result, answer, sessionId, usd, timeoutSec };
  } finally {
    guard.release();
  }
}

type Verdict = { done: Omit<TirionResult, "usd"> } | { retry: Error } | { approval: Error };

/** The completed answer, or a throw; an error worth another call is returned instead. */
function judge({ result, answer, sessionId, timeoutSec }: CallResult, provider: string): Verdict {
  if (result.timedOut || result.code === 143 || result.signal === "SIGTERM") throw new Error(`tirion timed out after ${timeoutSec}s`);
  const completed = result.code === 0 && answer?.outcome?.status === "completed";
  if (answer && (completed || answer.provider) && answer.provider !== provider) {
    throw new Error(`tirion answered with provider ${shortError(String(answer.provider))}, not ${provider}`);
  }
  if (completed) {
    if (!sessionId) throw new Error("tirion completed without a session id");
    return { done: { sessionId, text: answer.final_text ?? "", model: answer.effective_model ?? "" } };
  }
  const reason = errorText(answer, result.stderr);
  const failure = new Error(`tirion failed (exit ${result.code ?? result.signal}, ${answer?.outcome?.status ?? "no result"}): ${shortError(reason)}`);
  if (reason.includes(APPROVAL_ERROR) && sessionId) return { approval: failure };
  if (result.code !== 75 && !RATE_LIMIT.test(reason)) throw failure;
  return { retry: failure };
}

export async function runTirion(request: TirionRequest, deps: TirionDependencies): Promise<TirionResult> {
  const { item, stage } = request;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let prompts = request.prompts ?? [`@${await writePrompt(request, deps.stateDir)}`];
  let resume = request.resume;
  let usd = 0;
  let waits = 0;
  let approvals = 0;
  for (;;) {
    const call = await callTirion(request, deps, prompts, resume, sleep, now);
    usd += call.usd;
    deps.signal?.throwIfAborted();
    const verdict = judge(call, deps.config.tirionProvider);
    // Summed over this call's retries, to the micro-dollar.
    if ("done" in verdict) return { ...verdict.done, usd: Math.round(usd * 1e6) / 1e6 };

    if ("approval" in verdict) {
      if (approvals === MAX_APPROVAL_RESUMES) throw verdict.approval;
      approvals += 1;
      resume = call.sessionId;
      // The approval note stands in for the first prompt; the later ones still have to be asked.
      prompts = [`@${await writePrompt({ item, stage, prompt: APPROVAL_PROMPT }, deps.stateDir)}`, ...prompts.slice(1)];
      await appendTimelineEvent(deps.runDir, { agent: stage, step: stage, tirionSession: call.sessionId, note: `${item}: tirion needed an approval; resuming the session (${approvals}/${MAX_APPROVAL_RESUMES})` }, now);
      continue;
    }

    const waitMs = waits === 0 ? FIRST_WAIT_MS : NEXT_WAIT_MS;
    waits += 1;
    const resumeAt = now().getTime() + waitMs;
    if (resumeAt > Date.parse(deps.config.tirionUntil) - MIN_CALL_MS || resumeAt >= await hoursEndMs(deps)) throw verdict.retry;
    resume = call.sessionId;
    await appendTimelineEvent(deps.runDir, { agent: stage, step: stage, tirionSession: call.sessionId, note: `${item}: tirion unavailable (exit ${call.result.code}); retrying in ${waitMs / 1000}s` }, now);
    await sleep(waitMs);
  }
}
