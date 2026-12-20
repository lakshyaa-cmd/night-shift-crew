import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider, OmegaSpendAttemptSettlement } from "@future-agi/omega-core";
import type { NightshiftConfig } from "../config.js";

const warnedDirs = new Set<string>();

export interface SpendEntry {
  at: string;
  source: "model" | "tool";
  item: string;
  stage: string;
  usd: number;
  unpriced?: true;
}

async function readEntries(stateDir: string, onTorn?: (count: number) => void | Promise<void>): Promise<SpendEntry[]> {
  let text: string;
  try { text = await readFile(join(stateDir, "spend.jsonl"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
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

export function guardModelProvider(
  provider: ModelProvider,
  stateDir: string,
  cfg: Pick<NightshiftConfig, "budgetUsd" | "maxCallUsd">,
  onTorn?: (count: number) => void | Promise<void>,
): ModelProvider {
  return {
    ...provider,
    generate: async (request) => {
      await assertCallBudget(stateDir, cfg, onTorn);
      return provider.generate(request);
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
