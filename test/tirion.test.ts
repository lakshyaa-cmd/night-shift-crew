import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findTirionSession, runTirion, type TirionDependencies, type TirionRequest } from "../src/tirion.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

// Call n follows plan.json[n] (the last entry repeats) and saves what it received in call-n.json.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
let n = 0;
while (fs.existsSync(path.join(dir, "call-" + n + ".json"))) n += 1;
const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8"));
const step = plan[Math.min(n, plan.length - 1)];
const args = process.argv.slice(2);
const first = args[args.indexOf("--prompt") + 1];
const prompt = first.startsWith("@") ? fs.readFileSync(first.slice(1), "utf8") : first;
if (step.ignoreTerm) process.on("SIGTERM", () => {});
fs.writeFileSync(path.join(dir, "call-" + n + ".json"), JSON.stringify({ args, env: process.env, prompt, cwd: process.cwd(), pid: process.pid }));
if (step.session) process.stderr.write("tirion: session " + step.session + "\\n");
if (step.stderr) process.stderr.write(step.stderr);
const finish = () => {
  if (step.answer) process.stdout.write(JSON.stringify(step.answer));
  process.exitCode = step.exit ?? 0;
};
if (step.hang) setInterval(() => {}, 1000);
else if (step.release) {
  const timer = setInterval(() => { if (fs.existsSync(path.join(dir, "release"))) { clearInterval(timer); finish(); } }, 10);
} else finish();
`;

const usage = (estimated: number, covered = 0) => ({ estimated_usd_micros: estimated, subscription_covered_usd_micros: covered });
const answer = (extra: Record<string, unknown> = {}) => ({
  outcome: { status: "completed" }, session_id: "sess_a", final_text: "done", provider: "claude_code",
  effective_model: "claude-sonnet-5-6", usage: { turn: usage(100_000), session: usage(300_000) }, ...extra,
});
const ok = (extra: Record<string, unknown> = {}) => ({ session: "sess_a", answer: answer(extra) });

const config = {
  tirionProvider: "claude_code", tirionModel: "claude-sonnet-5-6", tirionUntil: "2026-12-24T00:00:00+05:30",
  budgetUsd: 5, maxCallUsd: 0.5, hours: 9,
};
const NOW = new Date("2026-12-23T12:00:00+05:30");

async function setup(plan: unknown[], overrides: Partial<TirionDependencies> = {}) {
  const root = await mkdtemp(join(tmpdir(), "night-shift-tirion-"));
  roots.push(root);
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "tirion"), FAKE);
  await chmod(join(bin, "tirion"), 0o755);
  await writeFile(join(bin, "plan.json"), JSON.stringify(plan));
  const stateDir = join(root, "state");
  const runDir = join(root, "run");
  const deps: TirionDependencies = {
    config, stateDir, runDir, now: () => NOW, env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
    sleep: async () => {}, ...overrides,
  };
  const request: TirionRequest = { cwd: root, prompt: "write tests", item: "item-1", stage: "test", durableRunId: "run-1" };
  const lines = async (name: string) => (await readFile(join(stateDir, name), "utf8").catch(() => ""))
    .split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  const call = async (n: number) => JSON.parse(await readFile(join(bin, `call-${n}.json`), "utf8")) as {
    args: string[]; env: Record<string, string>; prompt: string; cwd: string; pid: number;
  };
  const flag = async (n: number, name: string) => { const { args } = await call(n); return args[args.indexOf(name) + 1]; };
  return { root, bin, stateDir, runDir, deps, request, call, flag, spend: () => lines("spend.jsonl"), sessions: () => lines("tirion-sessions.jsonl") };
}

const exists = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("runTirion", () => {
  it("runs tirion with the required flags and provider, and returns its answer", async () => {
    const t = await setup([ok()]);
    await expect(runTirion({ ...t.request, mode: "ask" }, t.deps)).resolves.toEqual({ sessionId: "sess_a", text: "done", model: "claude-sonnet-5-6", usd: 0.3 });
    const { args, env, prompt } = await t.call(0);
    const file = args[1]!;
    expect(file.startsWith(`@${join(t.stateDir, "prompts", "item-1-test-")}`)).toBe(true);
    expect(args).toEqual(["--prompt", file, "--format", "result-json", "--access", "workspace", "--prompt-permission-mode", "fail-on-ask", "--timeout", "900", "--cd", t.root, "--mode", "ask"]);
    expect(prompt).toBe("write tests");
    expect(env).toMatchObject({ TIRION_BUILD_PROVIDER_PROFILE: "claude_code", TIRION_BUILD_BASE_MODEL: "claude-sonnet-5-6" });
    expect(await t.spend()).toEqual([{ at: NOW.toISOString(), source: "tool", item: "item-1", stage: "test", usd: 0.3, coveredUsd: 0 }]);
  });

  it("passes several prompts as written, and keeps the later ones after an approval", async () => {
    const refused = { session: "sess_a", exit: 1, answer: answer({ outcome: { status: "failed" }, error: "non-interactive prompt requested permission" }) };
    const t = await setup([refused, ok()]);
    await runTirion({ cwd: t.root, prompts: ["/review", "then this"], item: "item-1", stage: "test", durableRunId: "run-1" }, t.deps);
    expect((await t.call(0)).args.slice(0, 4)).toEqual(["--prompt", "/review", "--prompt", "then this"]);
    const { args } = await t.call(1);
    expect(args.slice(0, 3)).toEqual(["--resume", "sess_a", "--prompt"]);
    expect(args.slice(4, 6)).toEqual(["--prompt", "then this"]);
  });

  it("reads a given prompt file", async () => {
    const t = await setup([ok()]);
    const promptFile = join(t.root, "given.md");
    await writeFile(promptFile, "from a file");
    await runTirion({ cwd: t.root, promptFile, item: "item-1", stage: "test", durableRunId: "run-1" }, t.deps);
    expect(await t.call(0)).toMatchObject({ prompt: "from a file" });
  });

  it("keeps secrets out of the child env", async () => {
    const t = await setup([ok()]);
    const secrets = { GEMINI_API_KEY: "gemini-secret", ANTHROPIC_API_KEY: "anthropic-secret", SONAR_TOKEN: "sonar-secret", GH_TOKEN: "gh-secret", GITHUB_TOKEN: "github-secret", DISCORD_WEBHOOK_URL: "webhook-secret" };
    await runTirion(t.request, { ...t.deps, env: { ...t.deps.env, ...secrets } });
    const { env } = await t.call(0);
    for (const name of Object.keys(secrets)) expect(env).not.toHaveProperty(name);
  });

  it("saves the session before the call ends", async () => {
    const t = await setup([{ ...ok(), release: true }]);
    const running = runTirion(t.request, t.deps);
    await vi.waitFor(() => expect(findTirionSession(t.stateDir, "run-1")).toBe("sess_a"), { timeout: 5_000 });
    expect(await t.spend()).toEqual([]);
    expect(await t.sessions()).toEqual([{ durableRunId: "run-1", item: "item-1", stage: "test", at: NOW.toISOString(), sessionId: "sess_a", total: { estimated: 0, covered: 0 } }]);
    await writeFile(join(t.bin, "release"), "");
    await running;
  });

  it("finds the last session of a run and ignores torn lines", async () => {
    const t = await setup([ok()]);
    expect(findTirionSession(t.stateDir, "run-1")).toBeUndefined();
    await mkdir(t.stateDir, { recursive: true });
    await writeFile(join(t.stateDir, "tirion-sessions.jsonl"), [
      JSON.stringify({ durableRunId: "run-1", sessionId: "sess_old" }),
      JSON.stringify({ durableRunId: "run-1", sessionId: "sess_new" }),
      JSON.stringify({ durableRunId: "run-2", sessionId: "sess_other" }),
      "null",
      '{"durableRunId":"run-1","sess',
    ].join("\n"));
    expect(findTirionSession(t.stateDir, "run-1")).toBe("sess_new");
    // The next line starts on its own, not glued to the torn one.
    await runTirion({ ...t.request, durableRunId: "run-3" }, t.deps);
    expect(findTirionSession(t.stateDir, "run-3")).toBe("sess_a");
  });

  it("charges a resumed session only what the crew has not recorded", async () => {
    const t = await setup([
      ok({ usage: { turn: usage(1), session: usage(300_000, 100_000) } }),
      ok({ usage: { turn: usage(1), session: usage(800_000, 200_000) } }),
    ]);
    expect((await runTirion(t.request, t.deps)).usd).toBe(0.2);
    expect((await runTirion({ ...t.request, stage: "fix", resume: "sess_a" }, t.deps)).usd).toBe(0.4);
    expect((await t.call(1)).args.slice(0, 2)).toEqual(["--resume", "sess_a"]);
    expect(await t.spend()).toMatchObject([{ usd: 0.2, coveredUsd: 0.1 }, { stage: "fix", usd: 0.4, coveredUsd: 0.1 }]);
    expect((await t.sessions()).at(-1)).toMatchObject({ sessionId: "sess_a", total: { estimated: 800_000, covered: 200_000 } });
  });

  it("charges a resumed session with no recorded total its last turn", async () => {
    const t = await setup([ok({ usage: { turn: usage(70_000, 20_000), session: usage(900_000) } })]);
    expect((await runTirion({ ...t.request, resume: "sess_a" }, t.deps)).usd).toBe(0.05);
    expect(await t.spend()).toMatchObject([{ usd: 0.05, coveredUsd: 0.02 }]);
  });

  it("never records negative spend", async () => {
    const t = await setup([ok({ usage: { session: usage(100, 500) } })]);
    expect((await runTirion(t.request, t.deps)).usd).toBe(0);
    expect(await t.spend()).toMatchObject([{ usd: 0, coveredUsd: 0.0005 }]);
  });

  it.each([
    ["no usage", undefined],
    ["a non-numeric cost", { session: { estimated_usd_micros: "12" } }],
    ["a non-numeric covered part", { session: { estimated_usd_micros: 12, subscription_covered_usd_micros: "1" } }],
  ])("records unpriced spend for %s", async (_name, reported) => {
    const t = await setup([ok({ usage: reported })]);
    expect((await runTirion(t.request, t.deps)).usd).toBe(0);
    expect(await t.spend()).toMatchObject([{ usd: 0, unpriced: true }]);
  });

  it("refuses a call over budget without starting tirion", async () => {
    const t = await setup([ok()], { config: { ...config, budgetUsd: 0.4 } });
    await expect(runTirion(t.request, t.deps)).rejects.toThrow("stopped: budget");
    await expect(t.call(0)).rejects.toThrow();
  });

  it("waits and retries in the same session after exit 75 and rate limits", async () => {
    const waits: number[] = [];
    const t = await setup([
      { session: "sess_a", exit: 75, answer: answer({ outcome: { status: "failed" }, usage: { session: usage(100_000) } }) },
      { exit: 1, answer: answer({ outcome: { status: "failed" }, error: "Rate limit reached", usage: { session: usage(200_000) } }) },
      ok(),
    ], { sleep: async (ms) => { waits.push(ms); } });
    await expect(runTirion(t.request, t.deps)).resolves.toMatchObject({ sessionId: "sess_a", usd: 0.3 });
    expect(waits).toEqual([300_000, 900_000]);
    expect((await t.call(0)).args).not.toContain("--resume");
    expect(await t.flag(1, "--resume")).toBe("sess_a");
    expect(await t.flag(2, "--resume")).toBe("sess_a");
    expect(await t.spend()).toMatchObject([{ usd: 0.1 }, { usd: 0.1 }, { usd: 0.1 }]);
    const timeline = await readFile(join(t.runDir, "timeline.log"), "utf8");
    expect(timeline).toContain("retrying in 300s");
    expect(timeline).toContain("retrying in 900s");
  });

  it.each([
    ["the hours cap", "2026-12-23T11:00:00+05:30", { hours: 1.05 }],
    ["tirionUntil", undefined, { tirionUntil: "2026-12-23T12:05:30+05:30" }],
  ])("does not wait past %s", async (_name, startTime, override) => {
    const sleep = vi.fn(async () => {});
    const t = await setup([{ exit: 75, stderr: "provider lost" }], { sleep, config: { ...config, ...override } });
    if (startTime) {
      await mkdir(t.stateDir, { recursive: true });
      await writeFile(join(t.stateDir, "start-time"), startTime);
    }
    await expect(runTirion(t.request, t.deps)).rejects.toThrow("tirion failed (exit 75, no result): provider lost");
    expect(sleep).not.toHaveBeenCalled();
    expect(await t.spend()).toMatchObject([{ unpriced: true }]);
  });

  it("fails on exit 143 and records the usage it reported", async () => {
    const t = await setup([{ session: "sess_a", exit: 143, answer: answer({ outcome: { status: "cancelled" } }) }]);
    await expect(runTirion({ ...t.request, timeoutSec: 120 }, t.deps)).rejects.toThrow("tirion timed out after 120s");
    expect(await t.spend()).toMatchObject([{ usd: 0.3 }]);
  });

  it("fails with its own timeout when tirion hangs", async () => {
    // 60 s left and a 59 s grace leave a 1 s timer.
    const t = await setup([{ hang: true }], { config: { ...config, tirionUntil: "2026-12-23T12:01:00+05:30" }, killGraceMs: 59_000 });
    await expect(runTirion(t.request, t.deps)).rejects.toThrow("tirion timed out after 60s");
    expect(await t.spend()).toMatchObject([{ unpriced: true }]);
  });

  it("kills the child when the crew exits", async () => {
    const host = Object.assign(new EventEmitter(), { pid: 1, kill: () => {} });
    const t = await setup([{ hang: true, ignoreTerm: true }], { host });
    const failed = expect(runTirion(t.request, t.deps)).rejects.toThrow("tirion failed (exit SIGKILL");
    await vi.waitFor(async () => { await t.call(0); }, { timeout: 5_000 });
    host.emit("exit");
    await failed;
    expect(exists((await t.call(0)).pid)).toBe(false);
  });

  it("fails on a failed outcome with a redacted, shortened message", async () => {
    vi.stubEnv("FAKE_API_KEY", "super-secret-value");
    const t = await setup([{ exit: 1, answer: answer({ outcome: { status: "failed" }, error: `${"x".repeat(2000)} super-secret-value` }) }]);
    const error = await runTirion(t.request, t.deps).then(() => new Error("resolved"), (reason: Error) => reason);
    expect(error.message).toContain("tirion failed (exit 1, failed)");
    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain("super-secret-value");
    expect(error.message.length).toBeLessThan(600);
  });

  it("refuses an answer from another provider and still records its cost", async () => {
    const t = await setup([ok({ provider: "openai" })]);
    await expect(runTirion(t.request, t.deps)).rejects.toThrow("tirion answered with provider openai, not claude_code");
    expect(await t.spend()).toMatchObject([{ usd: 0.3 }]);
  });

  it.each(["2026-12-23T11:59:00+05:30", "2026-12-23T12:00:59+05:30"])("starts no call when tirionUntil is %s", async (tirionUntil) => {
    const t = await setup([ok()], { config: { ...config, tirionUntil } });
    await expect(runTirion(t.request, t.deps)).rejects.toThrow(`tirion not allowed after ${tirionUntil}`);
    await expect(t.call(0)).rejects.toThrow();
    expect(await t.spend()).toEqual([]);
  });

  it("shortens the timeout so a call cannot run past tirionUntil", async () => {
    const t = await setup([ok()], { config: { ...config, tirionUntil: "2026-12-23T12:02:00+05:30" } });
    await runTirion(t.request, t.deps);
    expect(await t.flag(0, "--timeout")).toBe("120");
  });

  it.each([false, true])("kills the child on abort (ignores SIGTERM: %s)", async (ignoreTerm) => {
    const abort = new AbortController();
    const t = await setup([{ hang: true, ignoreTerm }], { signal: abort.signal, killGraceMs: 200 });
    const running = runTirion(t.request, t.deps);
    const failed = expect(running).rejects.toThrow("aborted");
    await vi.waitFor(async () => { await t.call(0); }, { timeout: 5_000 });
    abort.abort();
    await failed;
    expect(exists((await t.call(0)).pid)).toBe(false);
  });

  it.each(["SIGINT", "SIGTERM"])("kills the child on %s, then passes the signal on", async (signal) => {
    const kill = vi.fn();
    const host = Object.assign(new EventEmitter(), { pid: 4242, kill });
    const t = await setup([{ session: "sess_a", hang: true }], { host });
    const running = runTirion(t.request, t.deps);
    const failed = expect(running).rejects.toThrow(`tirion stopped by ${signal}`);
    await vi.waitFor(async () => { await t.call(0); }, { timeout: 5_000 });
    host.emit(signal);
    await failed;
    expect(exists((await t.call(0)).pid)).toBe(false);
    expect(kill).toHaveBeenCalledExactlyOnceWith(4242, signal);
    expect(host.eventNames()).toEqual([]);
  });

  it("charges the whole session when a fresh call was killed after its session line", async () => {
    const abort = new AbortController();
    const t = await setup([{ session: "sess_a", hang: true }, ok({ usage: { turn: usage(10_000), session: usage(500_000) } })]);
    const failed = expect(runTirion(t.request, { ...t.deps, signal: abort.signal })).rejects.toThrow("aborted");
    await vi.waitFor(() => expect(findTirionSession(t.stateDir, "run-1")).toBe("sess_a"), { timeout: 5_000 });
    abort.abort();
    await failed;
    expect((await runTirion({ ...t.request, resume: "sess_a" }, t.deps)).usd).toBe(0.5);
  });

  const needsApproval = {
    session: "sess_a", exit: 1,
    answer: answer({ outcome: { status: "failed" }, error: "non-interactive prompt requested permission: shell", usage: { session: usage(100_000) } }),
  };

  it("resumes at once after a command needed approval, and sums the cost", async () => {
    const sleep = vi.fn(async () => {});
    const t = await setup([needsApproval, ok()], { sleep });
    await expect(runTirion(t.request, t.deps)).resolves.toMatchObject({ sessionId: "sess_a", usd: 0.3 });
    expect(sleep).not.toHaveBeenCalled();
    expect(await t.flag(1, "--resume")).toBe("sess_a");
    expect((await t.call(1)).prompt).toBe("Your last command needed an approval that nobody can give, so the run stopped. Continue the same task without it: use your own file tools and plain single commands.");
    expect(await t.spend()).toMatchObject([{ usd: 0.1 }, { usd: 0.2 }]);
    expect(await readFile(join(t.runDir, "timeline.log"), "utf8")).toContain("resuming the session (1/2)");
  });

  it("gives up after two approval resumes", async () => {
    const t = await setup([needsApproval]);
    await expect(runTirion(t.request, t.deps)).rejects.toThrow("tirion failed (exit 1, failed): non-interactive prompt requested permission");
    expect(await t.flag(2, "--resume")).toBe("sess_a");
    await expect(t.call(3)).rejects.toThrow();
  });

  it.each([
    ["the budget", { config: { ...config, budgetUsd: 0.55 } }, "stopped: budget"],
    ["tirionUntil", {}, "tirion not allowed after"],
  ])("checks %s again before an approval resume", async (name, overrides, message) => {
    let calls = 0;
    // The clock jumps past tirionUntil once the first call has returned.
    const now = () => name === "tirionUntil" && ++calls > 2 ? new Date(config.tirionUntil) : NOW;
    const t = await setup([needsApproval], { ...overrides, now });
    await expect(runTirion(t.request, t.deps)).rejects.toThrow(message);
    await expect(t.call(1)).rejects.toThrow();
  });

  const HEADLESS = "/usr/local/bin/tirion --prompt @p.md --format result-json --access workspace";
  const realSleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

  async function withPidFile(text: string, overrides: Partial<TirionDependencies>) {
    const t = await setup([ok()], overrides);
    await mkdir(t.stateDir, { recursive: true });
    const path = join(t.stateDir, "tirion.pid");
    await writeFile(path, text);
    const timeline = () => readFile(join(t.runDir, "timeline.log"), "utf8").catch(() => "");
    return { ...t, path, timeline };
  }

  async function bystander() {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    await once(child, "spawn");
    return child;
  }

  it("keeps the running child's pid on file until it has ended", async () => {
    const t = await setup([{ ...ok(), release: true }]);
    const running = runTirion(t.request, t.deps);
    await vi.waitFor(async () => { await t.call(0); }, { timeout: 5_000 });
    expect(await readFile(join(t.stateDir, "tirion.pid"), "utf8")).toBe(String((await t.call(0)).pid));
    await writeFile(join(t.bin, "release"), "");
    await running;
    await expect(readFile(join(t.stateDir, "tirion.pid"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("kills a leftover tirion before starting a call", async () => {
    const old = await bystander();
    const gone = once(old, "exit");
    const t = await withPidFile(String(old.pid), { commandOf: async () => HEADLESS, sleep: realSleep });
    await runTirion(t.request, t.deps);
    await expect(gone).resolves.toEqual([null, "SIGKILL"]);
    expect(await t.timeline()).toContain(`stopped a leftover tirion (pid ${old.pid})`);
  });

  it.each(["vim notes-on-tirion.md", "other-tool --format result-json"])("leaves a reused pid alone: %s", async (command) => {
    const other = await bystander();
    try {
      const t = await withPidFile(String(other.pid), { commandOf: async () => command });
      await runTirion(t.request, t.deps);
      expect(exists(other.pid!)).toBe(true);
      expect(await t.timeline()).not.toContain("leftover");
      await expect(readFile(t.path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally { other.kill("SIGKILL"); }
  });

  it("ignores the pid of a process that has ended", async () => {
    const old = await bystander();
    const gone = once(old, "exit");
    old.kill("SIGKILL");
    await gone;
    const commandOf = vi.fn(async () => HEADLESS);
    const t = await withPidFile(String(old.pid), { commandOf });
    await runTirion(t.request, t.deps);
    expect(commandOf).not.toHaveBeenCalled();
    expect(await t.timeline()).not.toContain("leftover");
  });

  it.each(["", "not a pid", "0", "-1"])("removes an unreadable pid file holding %j", async (text) => {
    const commandOf = vi.fn(async () => HEADLESS);
    const t = await withPidFile(text, { commandOf });
    await runTirion(t.request, t.deps);
    expect(commandOf).not.toHaveBeenCalled();
    await expect(readFile(t.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("starts nothing while a leftover tirion will not die", async () => {
    const t = await withPidFile("4242", { commandOf: async () => HEADLESS });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try { await expect(runTirion(t.request, t.deps)).rejects.toThrow("a leftover tirion (pid 4242) did not stop"); }
    finally { kill.mockRestore(); }
    await expect(t.call(0)).rejects.toThrow();
    expect(await readFile(t.path, "utf8")).toBe("4242");
  });

  it("starts nothing when a live pid cannot be identified", async () => {
    const other = await bystander();
    try {
      const t = await withPidFile(String(other.pid), { commandOf: async () => { throw new Error("ps unavailable"); } });
      await expect(runTirion(t.request, t.deps)).rejects.toThrow("ps unavailable");
      expect(exists(other.pid!)).toBe(true);
      await expect(t.call(0)).rejects.toThrow();
    } finally { other.kill("SIGKILL"); }
  });

  it("reads the command line with ps by default", async () => {
    const other = await bystander();
    try {
      const t = await withPidFile(String(other.pid), {});
      await writeFile(join(t.bin, "ps"), `#!/bin/sh\necho "$@" > "${join(t.bin, "ps-args")}"\necho other\n`);
      await chmod(join(t.bin, "ps"), 0o755);
      vi.stubEnv("PATH", `${t.bin}${delimiter}${process.env.PATH}`);
      await runTirion(t.request, t.deps);
      expect(await readFile(join(t.bin, "ps-args"), "utf8")).toBe(`-ww -o command= -p ${other.pid}\n`);
    } finally { other.kill("SIGKILL"); }
  });

  it("reports a tirion that cannot start, with nothing spent", async () => {
    const t = await setup([ok()]);
    await expect(runTirion(t.request, { ...t.deps, env: { PATH: t.root } })).rejects.toThrow("tirion could not run");
    expect(await t.spend()).toEqual([]);
  });
});
