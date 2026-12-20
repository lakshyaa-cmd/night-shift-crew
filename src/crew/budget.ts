import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { OmegaSpendAttemptSettlement } from "@future-agi/omega-core";

export interface SpendEntry {
  at: string;
  source: "model" | "tool";
  item: string;
  stage: string;
  usd: number;
}

async function readEntries(stateDir: string): Promise<SpendEntry[]> {
  let text: string;
  try { text = await readFile(join(stateDir, "spend.jsonl"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.flatMap((line, index) => {
    try { return [JSON.parse(line) as SpendEntry]; }
    catch (error) {
      if (index === lines.length - 1 && !text.endsWith("\n")) return [];
      throw new Error(`Invalid spend.jsonl line ${index + 1}`, { cause: error });
    }
  });
}

export async function appendSpend(stateDir: string, entry: SpendEntry): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  await appendFile(join(stateDir, "spend.jsonl"), `${JSON.stringify(entry)}\n`);
}

export async function nightSpentUsd(stateDir: string): Promise<number> {
  return (await readEntries(stateDir)).reduce((total, entry) => total + entry.usd, 0);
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
