import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile as execFileCallback, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { vi } from "vitest";
import { runCrew as runRealCrew, type CrewOptions } from "../src/crew/stages.js";
import { stubStageWork } from "./stage-work.js";

export const execFile = promisify(execFileCallback);

// Every stage does stub work unless a test says otherwise.
export const runCrew = (options: CrewOptions) => runRealCrew({ stageWork: stubStageWork, ...options });

const tempDirs: string[] = [];
const children: ReturnType<typeof spawn>[] = [];
const originalOmegaHome = process.env.OMEGA_HOME;
export async function tempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "night-shift-crew-"));
  tempDirs.push(path);
  process.env.OMEGA_HOME = join(path, "omega");
  return path;
}
// Each test file calls this from its own afterEach.
export async function cleanup(): Promise<void> {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (originalOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = originalOmegaHome;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await Promise.all(children.splice(0).map(async (child) => {
    if (child.exitCode === null && child.signalCode === null) await once(child, "close");
  }));
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
}

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const baseConfig = {
  targetRepoPath: "", targetRepoSlug: "lakshyaa-cmd/chrono", baseBranch: "master",
  hours: 1, maxFiles: 1, budgetUsd: 5, maxCallUsd: 0.01, model: "scripted", ruleAllowlist: [], sabotageMutants: 3,
  tirionProvider: "claude_code", tirionModel: "claude-sonnet-5-6", tirionUntil: "2026-12-24T00:00:00+05:30",
};

export async function initTarget(root: string): Promise<string> {
  const target = join(root, "target");
  const origin = join(root, "lakshyaa-cmd", "chrono.git");
  await mkdir(dirname(origin), { recursive: true });
  await execFile("git", ["init", "--bare", "-b", "master", origin]);
  await mkdir(target, { recursive: true });
  await execFile("git", ["init", "-b", "master", target]);
  await execFile("git", ["-C", target, "remote", "add", "origin", "https://github.com/lakshyaa-cmd/chrono.git"]);
  await execFile("git", ["-C", target, "config", `url.${origin}.insteadOf`, "https://github.com/lakshyaa-cmd/chrono.git"]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial"]);
  await execFile("git", ["-C", target, "push", "-u", "origin", "master"]);
  await writeFile(join(target, "tracked.txt"), "original\n");
  await execFile("git", ["-C", target, "add", "tracked.txt"]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "tracked file"]);
  await execFile("git", ["-C", target, "push", "origin", "master"]);
  return target;
}

export async function testConfig(root: string) {
  return { ...baseConfig, targetRepoPath: await initTarget(root) };
}

export function spawnCrew(root: string, delayMs: number, stageCostUsd = 0, failStage?: { item: string; stage: string; times?: number }, retryDelaysMs: [number, number] = [60_000, 300_000]) {
  const configPath = join(root, "nightshift.yml");
  const runsDir = join(root, "runs");
  const code = `import { stubStageWork } from ${JSON.stringify(pathToFileURL(join(repoRoot, "test/stage-work.ts")).href)}; import { runCrew } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/crew/stages.ts")).href)}; import { loadConfig } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/config.ts")).href)}; await runCrew({ stageWork: stubStageWork, config: loadConfig(${JSON.stringify(configPath)}), runsDir: ${JSON.stringify(runsDir)}, stateDir: ${JSON.stringify(join(runsDir, "state"))}, delayMs: ${delayMs}, stageCostUsd: ${stageCostUsd}, failStage: ${JSON.stringify(failStage)}, retryDelaysMs: ${JSON.stringify(retryDelaysMs)}, gitDependencies: { exec: async (cmd, args, cwd) => { if (cmd === "lsof") throw Object.assign(new Error("none"), { code: 1, stdout: "" }); return (await import("node:child_process")).execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim(); }, sleep: async () => {} } });`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", code], {
    cwd: root,
    env: { ...process.env, OMEGA_HOME: join(root, "omega") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  return { child, output: () => output };
}
