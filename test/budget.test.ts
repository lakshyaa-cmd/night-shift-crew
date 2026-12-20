import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OmegaSpendAttemptSettlement } from "@future-agi/omega-core";
import { appendSpend, modelSpendHook, nightSpentUsd } from "../src/crew/budget.js";

const dirs: string[] = [];
async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "crew-spend-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

const entry = (usd: number) => ({ at: "2026-12-20T00:00:00.000Z", source: "tool" as const, item: "item-1", stage: "test", usd });

describe("night spend ledger", () => {
  it("returns zero when spend.jsonl is missing", async () => expect(await nightSpentUsd(await stateDir())).toBe(0));
  it("sums multiple lines", async () => {
    const dir = await stateDir();
    await appendSpend(dir, entry(0.02));
    await appendSpend(dir, { ...entry(0.03), source: "model" });
    expect(await nightSpentUsd(dir)).toBe(0.05);
  });
  it("ignores a torn final line", async () => {
    const dir = await stateDir();
    await appendSpend(dir, entry(0.02));
    await appendFile(join(dir, "spend.jsonl"), '{"at":"torn');
    expect(await nightSpentUsd(dir)).toBe(0.02);
  });
  it("throws with the line number for a malformed non-final line", async () => {
    const dir = await stateDir();
    await writeFile(join(dir, "spend.jsonl"), `${JSON.stringify(entry(0.01))}\nnot-json\n${JSON.stringify(entry(0.02))}\n`);
    await expect(nightSpentUsd(dir)).rejects.toThrow("spend.jsonl line 2");
  });
  it("appends the Omega model settlement through the ledger hook", async () => {
    const dir = await stateDir();
    const hook = modelSpendHook(dir, () => ({ item: "item-3", stage: "gate" }));
    await hook({ chargedSpend: { usd: 0.14 } } as OmegaSpendAttemptSettlement);
    const rows = (await readFile(join(dir, "spend.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as unknown);
    expect(rows).toMatchObject([{ source: "model", item: "item-3", stage: "gate", usd: 0.14 }]);
  });
});
