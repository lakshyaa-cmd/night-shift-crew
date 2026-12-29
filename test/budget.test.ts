import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ModelProviderHttpError, OmegaSpendBudgetExceededError, type ModelProvider, type ModelRequest, type OmegaSpendAttemptSettlement } from "@future-agi/omega-core";
import { ConfigLoadError } from "../src/config.js";
import { exitCodeFor } from "../src/main.js";
import { functionModel } from "@future-agi/omega-core/testing";
import { appendSpend, appendUnpricedSpend, guardModelProvider, incompleteAnswer, MODEL_OUTPUT_TOKENS, permanentModelError, modelSpendHook, nightSpentUsd, overBudget, assertCallBudget } from "../src/crew/budget.js";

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
  // A paid provider as the ledgers see it; 1000 estimated input tokens of gemini-2.5-flash cost $0.0003.
  const paid = (generate: ModelProvider["generate"], extra: Partial<ModelProvider> = {}): ModelProvider => ({
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid",
    hardBudget: { estimateInputTokens: () => 1000 }, generate, ...extra,
  } as ModelProvider);
  const paidRequest = { messages: [{ role: "user", content: "hi" }], tools: [], agent: { id: "test" } } as unknown as ModelRequest;
  const ok = async () => ({ content: "ok", usage: { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 } });

  it("caps each call, seeds the night ledger from spend.jsonl every call and writes one line per call", async () => {
    const dir = await stateDir();
    const settlements: OmegaSpendAttemptSettlement[] = [];
    const bounds: number[] = [];
    const hook = modelSpendHook(dir, () => ({ item: "item-1", stage: "test" }));
    const guarded = guardModelProvider(paid(async (request) => { bounds.push(request.maxOutputTokens!); return ok(); }), dir, { budgetUsd: 1, maxCallUsd: 0.001 }, undefined, {
      onSettle: async (settlement) => { settlements.push(settlement); await hook(settlement); },
    });
    await guarded.generate(paidRequest);
    await appendSpend(dir, entry(0.5));
    await guarded.generate(paidRequest);
    expect(bounds.every((bound) => bound > 0 && bound <= 280)).toBe(true);
    const rows = (await readFile(join(dir, "spend.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { source: string });
    expect(rows.map((row) => row.source)).toEqual(["model", "tool", "model"]);
    expect(settlements).toHaveLength(2);
    expect(settlements[1]!.spend.usd).toBeGreaterThan(0.5);
  });
  it("turns a refusal into a budget stop once the night is over budget", async () => {
    const dir = await stateDir();
    const guarded = guardModelProvider(paid(async () => {
      await appendSpend(dir, entry(0.9));
      throw new OmegaSpendBudgetExceededError({ status: "block", dimension: "usd", reason: "refused here" });
    }), dir, { budgetUsd: 1, maxCallUsd: 0.5 });
    await expect(guarded.generate(paidRequest)).rejects.toThrow("stopped: budget (refused here)");
  });
  it("reports Omega's usd refusal under budget as the per-call cap, without calling the provider", async () => {
    let calls = 0;
    const guarded = guardModelProvider(paid(async () => { calls += 1; return ok(); }), await stateDir(), { budgetUsd: 1, maxCallUsd: 0.0001 }, undefined, { onSettle: async () => {} });
    await expect(guarded.generate(paidRequest)).rejects.toThrow(/^call refused by the per-call cap \(.*USD budget/);
    expect(calls).toBe(0);
  });
  it.each([["usd", true], ["tokens", true], ["capability", false]] as const)("classifies a %s refusal from generate and stream", async (dimension, isBudget) => {
    const refuse = () => { throw new OmegaSpendBudgetExceededError({ status: "block", dimension, reason: "refused here" }); };
    const guarded = guardModelProvider(paid(async () => refuse(), { stream: async function* () { refuse(); } }), await stateDir(), { budgetUsd: 1, maxCallUsd: 0.5 });
    const drain = async () => { for await (const event of guarded.stream!(paidRequest)) void event; };
    for (const call of [() => guarded.generate(paidRequest), drain]) {
      const error = await call().then(() => undefined, (caught: unknown) => caught as Error);
      expect(error?.message).toBe(isBudget ? "call refused by the per-call cap (refused here)" : "refused here");
      expect(exitCodeFor(error)).toBe(isBudget ? 1 : 2);
    }
  });
  it("reports a provider the ledger cannot budget as a configuration error", async () => {
    const configErrors: unknown[] = [];
    const guarded = guardModelProvider(paid(ok, { honorsMaxOutputTokens: false }), await stateDir(), { budgetUsd: 1, maxCallUsd: 0.5 }, undefined, {
      onSettle: async () => {}, onConfigError: (error) => { configErrors.push(error); },
    });
    await expect(guarded.generate(paidRequest)).rejects.toBeInstanceOf(ConfigLoadError);
    expect(configErrors).toHaveLength(1);
  });
  it("guards stream and passes on only listed fields", async () => {
    const dir = await stateDir();
    let calls = 0;
    const hidden = Symbol("unguarded");
    const inner = paid(ok, { requestModel: "wire", stream: async function* () { calls += 1; } });
    const guarded = guardModelProvider({ ...inner, [hidden]: () => inner } as ModelProvider, dir, { budgetUsd: 1, maxCallUsd: 0.5 });
    expect(guarded).toMatchObject({ id: inner.id, requestModel: "wire", billing: "paid", honorsMaxOutputTokens: true });
    expect(Object.getOwnPropertySymbols(guarded)).toEqual([]);
    await appendSpend(dir, entry(0.6));
    await expect((async () => { for await (const event of guarded.stream!(paidRequest)) void event; })()).rejects.toThrow("stopped: budget");
    expect(calls).toBe(0);
  });
  it("skips blank lines instead of counting them as torn", async () => {
    const dir = await stateDir();
    await writeFile(join(dir, "spend.jsonl"), `\n${JSON.stringify(entry(0.1))}\n  \n\n${JSON.stringify(entry(0.2))}\n\n`);
    const torn: number[] = [];
    expect(await nightSpentUsd(dir, (count) => { torn.push(count); }, 0.5)).toBeCloseTo(0.3);
    expect(torn).toEqual([]);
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

describe("permanentModelError", () => {
  const http = (status: number, message = `Model provider x failed: ${status}`) => new ModelProviderHttpError(message, status);
  it("is true for a bad key, a missing model and spent quota, also when wrapped", () => {
    expect(permanentModelError(http(401))).toBe(true);
    expect(permanentModelError(http(403))).toBe(true);
    expect(permanentModelError(http(404))).toBe(true);
    expect(permanentModelError(http(429, "Model provider x failed: 429 You exceeded your current quota"))).toBe(true);
    expect(permanentModelError(new Error("wrapped", { cause: http(404) }))).toBe(true);
  });
  it("is false for errors a retry can cure, and for other errors", () => {
    expect(permanentModelError(http(429, "Model provider x failed: 429 rate limited"))).toBe(false);
    expect(permanentModelError(http(500))).toBe(false);
    expect(permanentModelError(http(503))).toBe(false);
    expect(permanentModelError(new Error("404 in a message only"))).toBe(false);
  });
});

it("turns a missing model into a config error that names it", async () => {
  const errors: ConfigLoadError[] = [];
  const provider = guardModelProvider({
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
    generate: async () => { throw new ModelProviderHttpError("Model provider google:gemini-2.5-flash failed: 404 gone", 404); },
  } as unknown as ModelProvider, await stateDir(), { budgetUsd: 5, maxCallUsd: 0.5 }, undefined, { onSettle: async () => {}, onConfigError: (error) => { errors.push(error); } });
  const request = { messages: [{ role: "user", content: "hi" }], tools: [], agent: { id: "test" } } as unknown as ModelRequest;
  await expect(provider.generate(request)).rejects.toThrow("model unavailable: Model provider google:gemini-2.5-flash failed: 404 gone");
  expect(errors).toHaveLength(1);
  expect(exitCodeFor(errors[0])).toBe(2);
});

describe("output room per call", () => {
  const paidProvider = (generate: ModelProvider["generate"]): ModelProvider => ({
    id: "google:gemini-3.5-flash-lite", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid",
    hardBudget: { estimateInputTokens: () => 1000 }, generate,
  } as ModelProvider);
  const request = { messages: [{ role: "user", content: "hi" }], tools: [], agent: { id: "test" } } as unknown as ModelRequest;
  const meter = { onSettle: async () => {} };

  it("asks for room for a whole test file, not Omega's 1024-token default", async () => {
    const caps: number[] = [];
    const guarded = guardModelProvider(paidProvider(async (call) => {
      caps.push(call.maxOutputTokens!);
      return { content: "ok", usage: { inputTokens: 1000, outputTokens: 2000, totalTokens: 3000 } };
    }), await stateDir(), { budgetUsd: 5, maxCallUsd: 0.5 }, undefined, meter);
    await expect(guarded.generate(request)).resolves.toMatchObject({ content: "ok" });
    expect(caps).toEqual([MODEL_OUTPUT_TOKENS]);
  });

  it("tries a cut-off answer once more at once, with twice the room", async () => {
    const caps: number[] = [];
    const guarded = guardModelProvider(paidProvider(async (call) => {
      caps.push(call.maxOutputTokens!);
      if (caps.length === 1) throw new Error("Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.");
      return { content: "ok", usage: { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 } };
    }), await stateDir(), { budgetUsd: 5, maxCallUsd: 0.5 }, undefined, meter);
    await expect(guarded.generate(request)).resolves.toMatchObject({ content: "ok" });
    expect(caps).toEqual([MODEL_OUTPUT_TOKENS, MODEL_OUTPUT_TOKENS * 2]);
  });

  it("gives up after the second cut-off answer", async () => {
    let calls = 0;
    const guarded = guardModelProvider(paidProvider(async () => { calls += 1; throw new Error("stream ended before a finish_reason"); }), await stateDir(), { budgetUsd: 5, maxCallUsd: 0.5 }, undefined, meter);
    await expect(guarded.generate(request)).rejects.toThrow("stream ended before a finish_reason");
    expect(calls).toBe(2);
  });

  it("knows a cut-off answer from other errors", () => {
    expect(incompleteAnswer(new Error("Provider reported 1043 output tokens after accepting a maxOutputTokens cap of 1024."))).toBe(true);
    expect(incompleteAnswer(new Error("Model provider x failed: 500"))).toBe(false);
  });
});
