import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { runCrew } from "../src/crew/stages.js";
import type { RunJest } from "../src/work/jest.js";
import { baseConfig, cleanup, execFile, initTarget, tempDir } from "./crew-helpers.js";

const paidStub = vi.hoisted(() => ({ provider: undefined as unknown }));
vi.mock("@future-agi/omega-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@future-agi/omega-core")>();
  return { ...actual, createProviderFromModel: (model: string) => (paidStub.provider as ModelProvider | undefined) ?? actual.createProviderFromModel(model) };
});

afterEach(async () => {
  paidStub.provider = undefined;
  await cleanup();
});

it("runs a whole item on a paid model: picks a file, writes and commits tests, plants bugs and writes the morning report", async () => {
  vi.stubEnv("GEMINI_API_KEY", "dummy-key");
  const prompts: string[] = [];
  paidStub.provider = {
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
    generate: async (request: ModelRequest) => {
      const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
      const selected = request.tools[0];
      const input = request.messages.at(-1)!.content as string;
      // The writer has no tools: it answers with the test file.
      if (!selected) { prompts.push(input); return { content: "```ts\ntest('a', () => expect(a()).toBe(1));\n```", usage }; }
      return { content: "", usage, toolCalls: [{ id: `call-${selected.name}`, name: selected.name, arguments: { handoff: input } }] };
    },
  } as ModelProvider;

  const root = await tempDir();
  const target = await initTarget(root);
  await mkdir(join(target, "src"), { recursive: true });
  await writeFile(join(target, "src/a.ts"), "export const a = () => (1 > 0 ? 1 : 2);\n");
  await execFile("git", ["-C", target, "add", "src/a.ts"]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "add a"]);
  await execFile("git", ["-C", target, "push", "origin", "master"]);

  // Mutated source fails the test; everything else passes.
  const runJest: RunJest = async (dir, _paths, options) => {
    if (options?.coverageFor) return { ran: true, passed: 1, failed: 0, failedTitles: [], failureMessages: [], lineCoverage: 100 };
    const mutated = !(await readFile(join(dir, "src/a.ts"), "utf8")).includes("1 > 0 ? 1 : 2");
    return mutated ? { ran: true, passed: 0, failed: 1, failedTitles: ["a"], failureMessages: ["boom"] } : { ran: true, passed: 1, failed: 0, failedTitles: [], failureMessages: [] };
  };
  const runsDir = join(root, "runs");
  await runCrew({
    config: { ...baseConfig, targetRepoPath: target, model: "google:gemini-2.5-flash", maxFiles: 1, sabotageMutants: 2 },
    runsDir, stateDir: join(runsDir, "state"), delayMs: 0, retryDelaysMs: [0, 0], now: () => new Date("2026-12-20T12:00:00.000Z"),
    realStages: true,
    work: { fileMeasures: async () => [{ path: "src/a.ts", coverage: 0, uncoveredLines: 1, linesToCover: 1 }], runJest },
  });

  expect(prompts[0]).toContain("Write a Jest test file (TypeScript, ts-jest) for src/a.ts");
  const { stdout: log } = await execFile("git", ["-C", target, "log", "-1", "--format=%s%n%b", "--name-only"]);
  expect(log).toContain("test: night shift tests for src/a.ts");
  expect(log).toContain("Night-Shift-Item:");
  expect(log).toContain("test/night-shift/a.test.ts");
  expect(await readFile(join(target, "src/a.ts"), "utf8")).toBe("export const a = () => (1 > 0 ? 1 : 2);\n");

  const report = await readFile(join(runsDir, "2026-12-20/morning-report.md"), "utf8");
  expect(report).toContain("- Files with new tests: 1 of 1");
  expect(report).toContain("- Planted bugs caught (mutation score): 2/2 (100%)");
  expect(report).toMatch(/\| `src\/a\.ts` \| 0% \| 100% \| 1 \| 2\/2 \| – \| \$\d+\.\d\d \|/);
  const timeline = await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8");
  expect(timeline).toContain("fix: not built");
  expect(timeline).toContain("gate: not built");
});

it("makes one paid call per attempt when a stage's work fails, instead of letting the model retry the tool", async () => {
  vi.stubEnv("GEMINI_API_KEY", "dummy-key");
  const calls: string[] = [];
  paidStub.provider = {
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
    generate: async (request: ModelRequest) => {
      calls.push(request.agent.id);
      const selected = request.tools[0]!;
      return { content: "", usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, toolCalls: [{ id: `call-${selected.name}`, name: selected.name, arguments: { handoff: request.messages.at(-1)!.content as string } }] };
    },
  } as ModelProvider;
  const root = await tempDir();
  const runsDir = join(root, "runs");
  await runCrew({
    config: { ...baseConfig, targetRepoPath: await initTarget(root), model: "google:gemini-2.5-flash", maxFiles: 1 },
    runsDir, stateDir: join(runsDir, "state"), delayMs: 0, retryDelaysMs: [0, 0], now: () => new Date("2026-12-20T12:00:00.000Z"),
    stageWork: { scout: async () => ({ file: "src/a.ts", note: "picked" }), test: async () => { throw new Error("jest is missing"); } },
  });
  expect(calls.filter((id) => id === "night-shift-test")).toHaveLength(3);
  expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain("gave up item-1 at test after 3/3 attempts: jest is missing");
});

it("puts a file whose tests never pass in the morning report, and uses the run's own handoff even when the model changes it", async () => {
  vi.stubEnv("GEMINI_API_KEY", "dummy-key");
  const writerPrompts: string[] = [];
  paidStub.provider = {
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
    generate: async (request: ModelRequest) => {
      const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
      const selected = request.tools[0];
      const input = request.messages.at(-1)!.content as string;
      if (!selected) { writerPrompts.push(input); return { content: "```ts\ntest('a', () => expect(1).toBe(2));\n```", usage }; }
      // A careless model: it copies the handoff with the wrong file name.
      return { content: "", usage, toolCalls: [{ id: `call-${selected.name}`, name: selected.name, arguments: { handoff: input.replaceAll("src/a.ts", "src/other.ts") } }] };
    },
  } as ModelProvider;
  const root = await tempDir();
  const target = await initTarget(root);
  await mkdir(join(target, "src"), { recursive: true });
  await writeFile(join(target, "src/a.ts"), "export const a = () => 1;\n");
  await execFile("git", ["-C", target, "add", "src/a.ts"]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "add a"]);
  await execFile("git", ["-C", target, "push", "origin", "master"]);
  const runsDir = join(root, "runs");
  const failing: RunJest = async () => ({ ran: true, passed: 0, failed: 1, failedTitles: ["a"], failureMessages: ["Expected: 2"] });
  await runCrew({
    config: { ...baseConfig, targetRepoPath: target, model: "google:gemini-2.5-flash", maxFiles: 1 },
    runsDir, stateDir: join(runsDir, "state"), delayMs: 0, retryDelaysMs: [0, 0], now: () => new Date("2026-12-20T12:00:00.000Z"),
    realStages: true,
    work: { fileMeasures: async () => [{ path: "src/a.ts", coverage: 0, uncoveredLines: 1, linesToCover: 1 }], runJest: failing },
  });

  expect(writerPrompts[0]).toContain("for src/a.ts");
  expect(writerPrompts.join("\n")).not.toContain("src/other.ts");
  const report = await readFile(join(runsDir, "2026-12-20/morning-report.md"), "utf8");
  expect(report).toContain("- item-1 `src/a.ts`: gave up at test: tests for src/a.ts still fail after 2 repairs: 1 failing, 0 flaky");
  expect(report).toContain("- Files with new tests: 0 of 1");
  // No failing test file is left in the target.
  await expect(readFile(join(target, "test/night-shift/a.test.ts"), "utf8")).rejects.toThrow();
});

it("stops the night at the first call when the model is gone, and still writes the morning report", async () => {
  vi.stubEnv("GEMINI_API_KEY", "dummy-key");
  const { ModelProviderHttpError } = await import("@future-agi/omega-core");
  let calls = 0;
  paidStub.provider = {
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
    generate: async () => {
      calls += 1;
      throw new ModelProviderHttpError('Model provider google:gemini-2.5-flash failed: 404 [{ "error": { "code": 404, "message": "This model models/gemini-2.5-flash is no longer available to new users.", "status": "NOT_FOUND" } } ]', 404);
    },
  } as ModelProvider;
  const root = await tempDir();
  const runsDir = join(root, "runs");
  await expect(runCrew({
    config: { ...baseConfig, targetRepoPath: await initTarget(root), model: "google:gemini-2.5-flash", maxFiles: 3 },
    runsDir, stateDir: join(runsDir, "state"), delayMs: 0, retryDelaysMs: [60_000, 300_000], now: () => new Date("2026-12-20T12:00:00.000Z"),
    stageWork: { scout: async () => ({ file: "src/a.ts", note: "picked" }), report: async () => ({ report: "unused", note: "unused" }) },
  })).rejects.toThrow("model unavailable");
  expect(calls).toBe(1);
  const timeline = await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8");
  expect(timeline).toContain("stopped: model unavailable: Model provider google:gemini-2.5-flash failed: 404 This model models/gemini-2.5-flash is no longer available to new users.");
  expect(timeline).not.toContain("waiting 60s");
  const report = await readFile(join(runsDir, "2026-12-20/morning-report.md"), "utf8");
  expect(report).toContain("- item-1: gave up at scout: model unavailable: Model provider google:gemini-2.5-flash failed: 404 This model models/gemini-2.5-flash is no longer available to new users.");
  expect(report).toContain("- Files with new tests: 0 of 1");
});

it("writes the morning report when Scout gives up, though no file was picked", async () => {
  vi.stubEnv("GEMINI_API_KEY", "dummy-key");
  paidStub.provider = {
    id: "google:gemini-2.5-flash", supports: ["text"], honorsMaxOutputTokens: true, billing: "paid", hardBudget: { estimateInputTokens: () => 1000 },
    generate: async (request: ModelRequest) => {
      const selected = request.tools[0]!;
      return { content: "", usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, toolCalls: [{ id: `call-${selected.name}`, name: selected.name, arguments: { handoff: request.messages.at(-1)!.content as string } }] };
    },
  } as ModelProvider;
  const root = await tempDir();
  const runsDir = join(root, "runs");
  await runCrew({
    config: { ...baseConfig, targetRepoPath: await initTarget(root), model: "google:gemini-2.5-flash", maxFiles: 1 },
    runsDir, stateDir: join(runsDir, "state"), delayMs: 0, retryDelaysMs: [0, 0], now: () => new Date("2026-12-20T12:00:00.000Z"),
    stageWork: { scout: async () => { throw new Error("SonarQube Cloud answered HTTP 401"); }, report: async () => ({ report: "unused", note: "unused" }) },
  });
  const report = await readFile(join(runsDir, "2026-12-20/morning-report.md"), "utf8");
  expect(report).toContain("- item-1: gave up at scout: SonarQube Cloud answered HTTP 401");
  expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain("morning report written without a model; 1 item(s) stopped before their report");
});
