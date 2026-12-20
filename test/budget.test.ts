import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelProvider, ModelRequest, OmegaSpendAttemptSettlement } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { appendSpend, appendUnpricedSpend, guardModelProvider, modelSpendHook, nightSpentUsd, overBudget, assertCallBudget } from "../src/crew/budget.js";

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
  it("rejects invalid spend and treats missing or null stored usd as over budget", async () => {
    const dir = await stateDir();
    await expect(appendSpend(dir, entry(Number.NaN))).rejects.toThrow("non-negative finite");
    await expect(appendSpend(dir, entry(-0.01))).rejects.toThrow("non-negative finite");
    await writeFile(join(dir, "spend.jsonl"), `${JSON.stringify({ ...entry(1), usd: null })}\n${JSON.stringify({ at: entry(1).at, source: entry(1).source, item: entry(1).item, stage: entry(1).stage })}\n`);
    expect(await nightSpentUsd(dir)).toBe(Number.POSITIVE_INFINITY);
    await expect(assertCallBudget(dir, { budgetUsd: 5, maxCallUsd: 0.5 })).rejects.toThrow("stopped: budget");
  });
  it("propagates spend-file I/O errors", async () => {
    const dir = await stateDir();
    await mkdir(join(dir, "spend.jsonl"));
    await expect(nightSpentUsd(dir)).rejects.toMatchObject({ code: "EISDIR" });
    await expect(appendSpend(dir, entry(0.1))).rejects.toMatchObject({ code: "EISDIR" });
  });
  it("sums multiple lines", async () => {
    const dir = await stateDir();
    await appendSpend(dir, entry(0.02));
    await appendSpend(dir, { ...entry(0.03), source: "model" });
    expect(await nightSpentUsd(dir)).toBe(0.05);
  });
  it("counts torn lines at maxCallUsd once and preserves later appends", async () => {
    const dir = await stateDir();
    await appendFile(join(dir, "spend.jsonl"), `garbage\n${JSON.stringify(entry(0.1))}`);
    const warnings: number[] = [];
    expect(await nightSpentUsd(dir, (count) => { warnings.push(count); }, 0.5)).toBe(0.6);
    await appendSpend(dir, entry(0.2));
    expect(await nightSpentUsd(dir, (count) => { warnings.push(count); }, 0.5)).toBe(0.8);
    expect(warnings).toEqual([1]);
  });
  it("records subscription calls with unknown cost as unpriced zero spend", async () => {
    const dir = await stateDir();
    await appendUnpricedSpend(dir, { at: "now", source: "tool", item: "item-1", stage: "test" });
    expect(JSON.parse((await readFile(join(dir, "spend.jsonl"), "utf8")).trim())).toMatchObject({ usd: 0, unpriced: true });
    expect(await nightSpentUsd(dir)).toBe(0);
  });
  it("guards each model request before the provider is called", async () => {
    const dir = await stateDir();
    let calls = 0;
    const provider = functionModel({ id: "scripted", respond: () => { calls += 1; return { content: "ok" }; } }) as ModelProvider;
    const guarded = guardModelProvider(provider, dir, { budgetUsd: 1, maxCallUsd: 0.5 });
    const request = { messages: [], tools: [], agent: { id: "test" } } as unknown as ModelRequest;
    await expect(guarded.generate(request)).resolves.toMatchObject({ content: "ok" });
    await appendSpend(dir, entry(0.6));
    await expect(guarded.generate(request)).rejects.toThrow("stopped: budget");
    expect(calls).toBe(1);
  });
  it("rejects a call that would cross the cap", async () => {
    const dir = await stateDir();
    await appendSpend(dir, entry(0.6));
    expect(overBudget(0.6, { budgetUsd: 1, maxCallUsd: 0.5 })).toBe(true);
    await expect(assertCallBudget(dir, { budgetUsd: 1, maxCallUsd: 0.5 })).rejects.toThrow("stopped: budget");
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
    expect(await nightSpentUsd(dir)).toBe(0.03);
  });
  it("appends the Omega model settlement through the ledger hook", async () => {
    const dir = await stateDir();
    const hook = modelSpendHook(dir, () => ({ item: "item-3", stage: "gate" }));
    await hook({ chargedSpend: { usd: 0.14 } } as OmegaSpendAttemptSettlement);
    const rows = (await readFile(join(dir, "spend.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as unknown);
    expect(rows).toMatchObject([{ source: "model", item: "item-3", stage: "gate", usd: 0.14 }]);
  });
});
