import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createRunCappedModelProvider, createSpendBudgetedModelProvider, createSpendBudgetLedger, ModelProviderHttpError, OmegaSpendBudgetExceededError,
  type ModelProvider, type ModelRequest, type ModelStreamEvent, type OmegaSpendAttemptSettlement,
} from "@future-agi/omega-core";
import { ConfigLoadError, type NightshiftConfig } from "../config.js";

const warnedDirs = new Set<string>();

export interface SpendEntry {
  at: string;
  source: "model" | "tool";
  item: string;
  stage: string;
  usd: number;
  /** Paid by a subscription: recorded, not counted as spend. */
  coveredUsd?: number;
  unpriced?: true;
}

async function readEntries(stateDir: string, onTorn?: (count: number) => void | Promise<void>): Promise<SpendEntry[]> {
  let text: string;
  try { text = await readFile(join(stateDir, "spend.jsonl"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  let torn = 0;
  const entries = lines.flatMap((line) => {
    try { return [JSON.parse(line) as SpendEntry]; }
    catch { torn += 1; return []; }
  });
  if (torn) await onTorn?.(torn);
  return entries;
}

export async function appendSpend(stateDir: string, entry: SpendEntry): Promise<void> {
  if (!Number.isFinite(entry.usd) || entry.usd < 0) throw new Error("spend usd must be a non-negative finite number");
  await mkdir(stateDir, { recursive: true });
  const path = join(stateDir, "spend.jsonl");
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  await appendFile(path, `${text && !text.endsWith("\n") ? "\n" : ""}${JSON.stringify(entry)}\n`);
}

export async function nightSpentUsd(stateDir: string, onTorn?: (count: number) => void | Promise<void>, maxCallUsd = 0): Promise<number> {
  let torn = 0;
  const entries = await readEntries(stateDir, async (count) => {
    torn = count;
    if (!warnedDirs.has(stateDir)) {
      warnedDirs.add(stateDir);
      await onTorn?.(count);
    }
  });
  return entries.reduce((total, entry) => total + (typeof entry.usd === "number" && Number.isFinite(entry.usd) && entry.usd >= 0 ? entry.usd : Number.POSITIVE_INFINITY), torn * maxCallUsd);
}

export function overBudget(spent: number, cfg: Pick<NightshiftConfig, "budgetUsd" | "maxCallUsd">): boolean {
  return spent + cfg.maxCallUsd > cfg.budgetUsd;
}

export async function assertCallBudget(stateDir: string, cfg: Pick<NightshiftConfig, "budgetUsd" | "maxCallUsd">, onTorn?: (count: number) => void | Promise<void>): Promise<void> {
  if (overBudget(await nightSpentUsd(stateDir, onTorn, cfg.maxCallUsd), cfg)) throw new Error("stopped: budget");
}

/** Spend ledgers for a paid provider: the night's (seeded from spend.jsonl, appends to it) and a per-call cap. */
export interface SpendMeter {
  onSettle: (settlement: OmegaSpendAttemptSettlement) => Promise<void>;
  onConfigError?: (error: ConfigLoadError) => void;
}

/** The most output tokens one model call may use: room for a whole test file, thinking included. */
export const MODEL_OUTPUT_TOKENS = 16_384;

/** True when the model's answer was cut off: its stream ended before a finish reason, or it stopped at the output cap. */
export function incompleteAnswer(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /stream ended before a finish_reason|answer is incomplete|after accepting a maxOutputTokens cap/i.test(text);
}

/**
 * True for a model answer that no retry can change: 401 or 403 (the key), 404 (the model is gone or
 * not open to this account) and a 429 for spent quota. Looks through wrapped errors' causes.
 */
export function permanentModelError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (current instanceof ModelProviderHttpError) {
      return current.status === 401 || current.status === 403 || current.status === 404 || current.status === 429 && !current.refused;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

export function guardModelProvider(
  provider: ModelProvider,
  stateDir: string,
  cfg: Pick<NightshiftConfig, "budgetUsd" | "maxCallUsd">,
  onTorn?: (count: number) => void | Promise<void>,
  meter?: SpendMeter,
): ModelProvider {
  // Built for each call, so the night ledger starts from all spend so far, tools and Tirion included.
  const forCall = async (outputTokens = MODEL_OUTPUT_TOKENS): Promise<ModelProvider> => {
    const usd = await nightSpentUsd(stateDir, onTorn, cfg.maxCallUsd);
    if (overBudget(usd, cfg)) throw new Error("stopped: budget");
    if (!meter) return provider;
    // Without reserveOutputTokens Omega sends maxOutputTokens 1024 to routes that declare no limit, too few for a test file.
    const night = createSpendBudgetedModelProvider(provider, createSpendBudgetLedger({
      policy: { maxRunUsd: cfg.budgetUsd, mode: "block", reserveOutputTokens: outputTokens },
      initialSpend: { inputTokens: 0, outputTokens: 0, totalTokens: 0, usd },
      onSettle: meter.onSettle,
    }));
    return createRunCappedModelProvider(night, createSpendBudgetLedger({ policy: { maxRunUsd: cfg.maxCallUsd, mode: "block", reserveOutputTokens: outputTokens } }));
  };
  const refusal = async (error: unknown): Promise<unknown> => {
    if (permanentModelError(error)) {
      // A missing model, a bad key or a spent quota fails every later call too, so the night stops now.
      const configError = new ConfigLoadError(`model unavailable: ${error instanceof Error ? error.message : String(error)}`);
      meter?.onConfigError?.(configError);
      return configError;
    }
    if (!(error instanceof OmegaSpendBudgetExceededError)) return error;
    if (error.dimension === "usd" || error.dimension === "tokens") {
      // Under budget only the per-call cap can have refused: that fails this attempt, not the night.
      const spentOut = overBudget(await nightSpentUsd(stateDir, onTorn, cfg.maxCallUsd), cfg);
      return new Error(spentOut ? `stopped: budget (${error.message})` : `call refused by the per-call cap (${error.message})`);
    }
    const configError = new ConfigLoadError(error.message);
    meter?.onConfigError?.(configError);
    return configError;
  };
  // Listed one by one, never spread: the physical-map and spend-binding symbols could reach around the guard.
  return {
    id: provider.id,
    supports: provider.supports,
    toolResultMedia: provider.toolResultMedia,
    honorsMaxOutputTokens: provider.honorsMaxOutputTokens,
    capabilities: provider.capabilities,
    limits: provider.limits,
    route: provider.route,
    requestModel: provider.requestModel,
    hardBudget: provider.hardBudget,
    billing: provider.billing,
    cacheWriteTtl: provider.cacheWriteTtl,
    billingSource: provider.billingSource,
    keepsTurnHints: provider.keepsTurnHints,
    smokeContract: provider.smokeContract,
    countTokens: provider.countTokens?.bind(provider),
    generate: async (request: ModelRequest) => {
      try { return await (await forCall()).generate(request); }
      catch (error) {
        if (!incompleteAnswer(error)) throw await refusal(error);
        // A cut-off answer gets one more try at once, with twice the room.
        try { return await (await forCall(MODEL_OUTPUT_TOKENS * 2)).generate(request); }
        catch (retryError) { throw await refusal(retryError); }
      }
    },
    stream: provider.stream && async function* (request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      try { yield* (await forCall()).stream!(request); }
      catch (error) { throw await refusal(error); }
    },
  };
}

export async function appendUnpricedSpend(stateDir: string, entry: Omit<SpendEntry, "usd" | "unpriced">): Promise<void> {
  await appendSpend(stateDir, { ...entry, usd: 0, unpriced: true });
}

export async function stageSpentUsd(stateDir: string, item: string, stage: string): Promise<number> {
  return (await readEntries(stateDir)).reduce((total, entry) => total + (entry.item === item && entry.stage === stage ? entry.usd : 0), 0);
}

export function modelSpendHook(
  stateDir: string,
  context: () => { item: string; stage: string },
): (settlement: OmegaSpendAttemptSettlement) => Promise<void> {
  return (settlement) => appendSpend(stateDir, {
    at: new Date().toISOString(), source: "model", ...context(), usd: settlement.chargedSpend.usd,
  });
}
